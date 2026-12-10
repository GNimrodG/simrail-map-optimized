using System.Diagnostics.CodeAnalysis;
using MessagePack;
using Microsoft.Extensions.Caching.Memory;
using Prometheus;
using Timer = System.Timers.Timer;

namespace SMOBackend.Utils;

/// <summary>MessagePack options for the cache files (not in the generic class, so there's one instance).</summary>
internal static class TtlCacheFile
{
    // Contractless, like v3's ContractlessStandardResolver, since
    // the cached types aren't [MessagePackObject]: v4's default options only handle annotated types.
    internal static readonly MessagePackSerializerOptions SerializerOptions = MessagePackSerializerOptions.Default with
    {
        Resolver = new MessagePackFormatterResolver(MessagePackFormatterFactory.Combine(
            MessagePackFormatterFactory.Default, new ReflectionFormatterFactory(annotatedOnly: false, allowPrivate: false)))
        {
            // v4 rejects a null in a non-nullable member by default; v3 didn't check, and API models are full of
            // `string X = null!` that the APIs leave null (e.g. Steam's PlayerSummary.PrimaryClanId)
            ValidateNullableAnnotations = false
        },

        // v4 refuses a stream message over 64 MB by default; the station timetable cache file is ~450 MB (v3 had no limit)
        MaxBufferedMessageSize = long.MaxValue
    };
}

/// <summary>
/// A simple in-memory cache with a time-to-live (TTL) for each entry.
/// </summary>
public sealed class TtlCache<TKey, TValue> : IDisposable
    where TKey : notnull
{
    private const int CleanupIntervalMs = 1000;
    private const int CleanupStaleThreshold = 64;

    private readonly MemoryCache _cache = new(new MemoryCacheOptions());
    private readonly SemaphoreSlim _fileSaveLock = new(1, 1); // Ensure only one save operation at a time
    private readonly Timer? _gaugeUpdateTimer;
    private readonly Queue<TKey> _insertionOrder = new();

    private readonly string _instanceName;
    private readonly int? _maxEntries;
    private readonly Lock _orderLock = new();
    private readonly TimeSpan? _ttl;
    private int _cleanupInProgress;
    private bool _disposed;
    private long _lastCleanupTick = Environment.TickCount64;

    /// <summary>
    ///     A simple in-memory cache with a time-to-live (TTL) for each entry.
    /// </summary>
    public TtlCache(TimeSpan? ttl, string? name = null, int? maxEntries = null)
    {
        _ttl = ttl;
        _instanceName = name ?? $"{typeof(TKey).Name}_{typeof(TValue).Name}";
        _maxEntries = maxEntries <= 0 ? null : maxEntries;

        if (_ttl == null) return;

        _gaugeUpdateTimer = new(_ttl.Value.TotalMilliseconds);
        _gaugeUpdateTimer.Elapsed += (_, _) => CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
        _gaugeUpdateTimer.AutoReset = true;
        _gaugeUpdateTimer.Start();
    }

    /// <inheritdoc cref="Dictionary{TKey,TValue}.Keys"/>
    public IEnumerable<TKey> Keys
    {
        get
        {
            lock (_orderLock)
            {
                return [.. _insertionOrder.Where(key => _cache.TryGetValue(key, out _))];
            }
        }
    }

    /// <inheritdoc cref="Dictionary{TKey,TValue}.Count" />
    public int Count => _cache.Count;

    // ReSharper disable once StaticMemberInGenericType
    private static Gauge CacheSizeGauge { get; } = Metrics.CreateGauge(
        "smo_cache_size",
        "Size of the keys in the TTL cache",
        new GaugeConfiguration
        {
            LabelNames = ["cache_name"]
        });

    /// <summary>
    ///     Gets or sets the value associated with the specified key.
    /// </summary>
    /// <param name="key">The key of the value to get or set.</param>
    /// <returns>The value associated with the specified key.</returns>
    /// <exception cref="KeyNotFoundException">Thrown when getting a value and the key is not found in the cache.</exception>
    public TValue this[TKey key]
    {
        get
        {
            if (TryGetValue(key, out var value))
                return value;

            throw new KeyNotFoundException($"The key '{key}' was not found in the cache.");
        }
        set => Set(key, value);
    }

    /// <inheritdoc cref="IDisposable.Dispose" />
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _gaugeUpdateTimer?.Stop();
        _gaugeUpdateTimer?.Dispose();

        // Clear cache contents before disposing
        Clear();

        _cache.Dispose();
        _fileSaveLock.Dispose();

        CacheSizeGauge.RemoveLabelled(_instanceName);
    }

    /// <summary>
    ///     Creates a TtlCache instance with TTL and max entries configured via environment variables.
    /// </summary>
    /// <param name="name">
    ///     The base name for the cache, used to derive environment variable names. For example, if name is
    ///     "MyCache", it will look for "MyCache_Duration" and "MyCache_MaxEntries" environment variables.
    /// </param>
    /// <param name="defaultTtt">The default TTL to use if the environment variable is not set or invalid.</param>
    /// <param name="defaultMaxEntries">
    ///     The default maximum number of entries to use if the environment variable is not set or
    ///     invalid. If null, there will be no limit on the number of entries.
    /// </param>
    /// <returns>>A new instance of TtlCache configured with the specified settings.</returns>
    public static TtlCache<TKey, TValue> CreateWithEnvSettings(string name, TimeSpan defaultTtt,
        int? defaultMaxEntries = null)
    {
        return new(StdUtils.GetEnvVarDuration(name + "_Duration", defaultTtt), name,
            StdUtils.GetEnvVar(name + "_MaxEntries", defaultMaxEntries ?? -1));
    }

    /// <summary>
    ///     Event that is triggered when a new key is added to the cache.
    /// </summary>
    public event EventHandler<TKey>? KeyAdded;

    private void EnforceCapacity()
    {
        if (_maxEntries is not { } limit) return;
        lock (_orderLock)
        {
            while (_cache.Count > limit && _insertionOrder.Count > 0)
            {
                var oldestKey = _insertionOrder.Dequeue();
                _cache.Remove(oldestKey);
            }

            // Clean up the insertion order queue by removing keys that are no longer in cache
            // This prevents memory leak when items expire naturally via TTL
            if (_insertionOrder.Count > _cache.Count * 2)
            {
                var validKeys = new Queue<TKey>(_cache.Count);
                while (_insertionOrder.TryDequeue(out var key))
                    if (_cache.TryGetValue(key, out _))
                        validKeys.Enqueue(key);

                _insertionOrder.Clear();
                foreach (var key in validKeys) _insertionOrder.Enqueue(key);
            }
        }

        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
    }

    private void CleanupExpiredEntriesUnderLock()
    {
        // Clean up the insertion order queue by removing keys that are no longer in cache
        if (_insertionOrder.Count <= 0) return;

        var validKeys = new Queue<TKey>(_cache.Count);
        while (_insertionOrder.TryDequeue(out var key))
            if (_cache.TryGetValue(key, out _))
                validKeys.Enqueue(key);

        _insertionOrder.Clear();
        foreach (var key in validKeys) _insertionOrder.Enqueue(key);
    }

    private void TryCleanupExpiredEntriesThrottled()
    {
        var staleCount = _insertionOrder.Count - _cache.Count;
        if (staleCount < CleanupStaleThreshold) return;

        var now = Environment.TickCount64;
        var lastCleanup = Interlocked.Read(ref _lastCleanupTick);
        if (now - lastCleanup < CleanupIntervalMs) return;

        if (Interlocked.Exchange(ref _cleanupInProgress, 1) == 1) return;

        try
        {
            lock (_orderLock)
            {
                if (_insertionOrder.Count > _cache.Count)
                    CleanupExpiredEntriesUnderLock();
            }

            Interlocked.Exchange(ref _lastCleanupTick, now);
        }
        finally
        {
            Volatile.Write(ref _cleanupInProgress, 0);
        }
    }

    private void AddEntry(TKey key, TValue value)
    {
        // Track insertion order only if this is a new key
        if (!_cache.TryGetValue(key, out _))
            lock (_orderLock)
            {
                _insertionOrder.Enqueue(key);
            }

        _cache.Set(key, value, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = _ttl
        });

        EnforceCapacity();

        // Cleanup stale insertion-order keys in a throttled way to avoid hot-path stalls.
        if (_insertionOrder.Count > _cache.Count) TryCleanupExpiredEntriesThrottled();
    }

    /// <inheritdoc cref="Dictionary{TKey,TValue}.Add"/>
    public void Add(TKey key, TValue value)
    {
        AddEntry(key, value);
        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
        KeyAdded?.Invoke(this, key);
    }

    /// <inheritdoc cref="Dictionary{TKey,TValue}.TryGetValue"/>
    public bool TryGetValue(TKey key, [MaybeNullWhen(false)] out TValue value)
    {
        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);

        // Cleanup stale insertion-order keys in a throttled way to avoid hot-path stalls.
        if (_insertionOrder.Count > _cache.Count) TryCleanupExpiredEntriesThrottled();

        if (_cache.TryGetValue(key, out var cachedValue) && cachedValue is TValue)
        {
            // Check if the cached value is of the expected type
            if (cachedValue is not TValue result)
            {
                value = default;
                return false;
            }

            // Cast the cached value to the expected type
            value = result;
            return true;
        }

        value = default;
        return false;
    }

    /// <inheritdoc cref="Dictionary{TKey,TValue}.ContainsKey"/>
    public bool ContainsKey(TKey key) => _cache.TryGetValue(key, out _);

    /// <inheritdoc cref="Dictionary{TKey,TValue}.Clear"/>
    public void Clear()
    {
        foreach (var key in _cache.Keys)
        {
            _cache.Remove(key);
        }

        lock (_orderLock)
        {
            _insertionOrder.Clear();
        }

        CacheSizeGauge.WithLabels(_instanceName).Set(0);
    }

    /// <summary>
    /// Gets the value for the specified key, or adds it if it doesn't exist.
    /// </summary>
    public TValue GetOrAdd(TKey key, Func<TValue> valueFactory)
    {
        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);

        if (TryGetValue(key, out var value) && value is not null)
            return value;

        value = valueFactory();
        Add(key, value);
        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
        KeyAdded?.Invoke(this, key);
        return value;
    }

    /// <summary>
    /// Sets the value for the specified key, adding it if it doesn't exist.
    /// </summary>
    public void Set(TKey key, TValue value) => Add(key, value);

    /// <summary>
    /// Removes the specified key from the cache.
    /// </summary>
    /// <param name="key">The key to remove.</param>
    /// <returns>True if the key was found and removed; otherwise, false.</returns>
    public bool Remove(TKey key)
    {
        if (!_cache.TryGetValue(key, out _)) return false;

        _cache.Remove(key);
        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
        return true;
    }

    /// <summary>
    /// Saves the cache to a file using MessagePack serialization.
    /// </summary>
    /// <param name="filePath">Path to the file to save to.</param>
    public async Task SaveToFileAsync(string filePath)
    {
        // Ensure only one save operation at a time to prevent file conflicts
        await _fileSaveLock.WaitAsync().NoContext();

        var tempFilePath = filePath + ".tmp";

        try
        {
            // Ensure the directory exists
            var directory = Path.GetDirectoryName(filePath);
            if (!string.IsNullOrEmpty(directory) && !Directory.Exists(directory))
                Directory.CreateDirectory(directory);

            await using var stream = new FileStream(
                tempFilePath,
                FileMode.Create,
                FileAccess.Write,
                FileShare.None,
                4096,
                true);

            var value = _cache.Keys.Where(key => _cache.Get(key) is TValue)
                .ToDictionary(key => (TKey)key, key => _cache.Get(key));

            await MessagePackSerializer.SerializeAsync(stream, value,
                TtlCacheFile.SerializerOptions).NoContext();

            await stream.FlushAsync().NoContext();

            stream.Close();

            // Rename the file to remove the .tmp extension
            if (File.Exists(filePath))
                File.Delete(filePath);

            // Verify temp file exists before attempting move
            if (File.Exists(tempFilePath))
                File.Move(tempFilePath, filePath, true);
        }
        catch (Exception)
        {
            // Clean up temp file if it exists and operation failed
            if (!File.Exists(tempFilePath)) throw;

            try
            {
                File.Delete(tempFilePath);
            }
            catch
            {
                // Ignore cleanup errors
            }

            throw;
        }
        finally
        {
            _fileSaveLock.Release();
        }
    }

    /// <summary>
    /// Loads the cache from a file using MessagePack serialization.
    /// </summary>
    /// <param name="filePath">Path to the file to load from.</param>
    public void LoadFromFile(string filePath)
    {
        var tempFilePath = filePath + ".tmp";

        // Delete leftover temp file if it exists
        if (File.Exists(tempFilePath))
            File.Delete(tempFilePath);

        using var stream = new FileStream(
            filePath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read,
            bufferSize: 4096,
            useAsync: false);

        var value = MessagePackSerializer.Deserialize<Dictionary<TKey, TValue>>(
            stream,
            TtlCacheFile.SerializerOptions);

        Clear();

        foreach (var kvp in value) AddEntry(kvp.Key, kvp.Value);

        CacheSizeGauge.WithLabels(_instanceName).Set(_cache.Count);
    }
}