using System.Net;
using Newtonsoft.Json;
using Prometheus;
using SMOBackend.Models.Steam;
using SMOBackend.Utils;

namespace SMOBackend.Services.ApiClients;

/// <summary>
///     A client for interacting with the Steam API to retrieve player summaries and statistics.
/// </summary>
public class SteamApiClient
{
    private const string BaseUrl = "https://api.steampowered.com/";
    private const string GetPlayerSummariesPath = "ISteamUser/GetPlayerSummaries/v2/";
    private const string GetUserStatsForGamePath = "ISteamUserStats/GetUserStatsForGame/v2/";
    private const string ResolveVanityUrlPath = "ISteamUser/ResolveVanityURL/v1/";
    private const string AppId = "1422130"; // SimRail App ID
    private const int MaxRetries = 2;
    private static readonly string DataDirectory = Path.Combine(AppContext.BaseDirectory, "data", "steam");
    private static readonly string PlayerSummaryCacheFile = Path.Combine(DataDirectory, "player-summaries-cache.bin");
    private static readonly string PlayerStatsCacheFile = Path.Combine(DataDirectory, "player-stats-cache.bin");

    private static readonly Summary CacheHits = Metrics
        .CreateSummary("steam_api_cache_hits", "Number of cache hits (1-minute sliding window)",
            new SummaryConfiguration
            {
                LabelNames = ["cache"],
                MaxAge = TimeSpan.FromMinutes(1),
                AgeBuckets = 5
            });

    private static readonly Summary CacheMisses = Metrics
        .CreateSummary("steam_api_cache_misses", "Number of cache misses (1-minute sliding window)",
            new SummaryConfiguration
            {
                LabelNames = ["cache"],
                MaxAge = TimeSpan.FromMinutes(1),
                AgeBuckets = 5
            });

    private readonly string _apiKey;

    private readonly HttpClient _httpClient;

    private readonly TimeSpan _retryDelay;

    private readonly TtlCache<string, PlayerStatsResponse> _playerStatsCache =
        new(TimeSpan.FromMinutes(10), "PlayerStatsCache");

    private readonly TtlCache<string, PlayerSummariesResponse> _playerSummariesCache =
        new(TimeSpan.FromHours(3), "PlayerSummariesCache");

    private readonly Lock _statsSaveLock = new();

    // vanity name -> Steam ID; "" when Steam found no such profile
    private readonly TtlCache<string, string> _vanityUrlCache = new(TimeSpan.FromHours(6), "VanityUrlCache");

    private readonly Lock _summariesSaveLock = new();

    /// <summary>
    ///     A client for interacting with the Steam API to retrieve player summaries and statistics.
    /// </summary>
    /// <param name="apiKey">The API key for accessing the Steam API.</param>
    /// <param name="httpHandler">Sends the requests, for tests. Null for the normal one.</param>
    /// <param name="retryDelay">The wait before the first retry, for tests. Null for the normal one (1 second).</param>
    public SteamApiClient(string apiKey, HttpMessageHandler? httpHandler = null, TimeSpan? retryDelay = null)
    {
        _apiKey = apiKey;
        _httpClient = httpHandler == null ? new() : new(httpHandler);
        _retryDelay = retryDelay ?? TimeSpan.FromSeconds(1);

        if (string.IsNullOrEmpty(_apiKey))
            return;

        Directory.CreateDirectory(DataDirectory);

        try
        {
            _playerSummariesCache.LoadFromFile(PlayerSummaryCacheFile);
            _playerStatsCache.LoadFromFile(PlayerStatsCacheFile);
        }
        catch (Exception)
        {
            // ignore errors when loading cache files
        }

        _playerSummariesCache.KeyAdded += (_, _) =>
        {
            lock (_summariesSaveLock)
            {
                _playerSummariesCache.SaveToFileAsync(PlayerSummaryCacheFile).NoContext();
            }
        };
        
        _playerStatsCache.KeyAdded += (_, _) =>
        {
            lock (_statsSaveLock)
            {
                _playerStatsCache.SaveToFileAsync(PlayerStatsCacheFile).NoContext();
            }
        };
    }

    /// <summary>
    ///     Indicates whether the Steam API client is available (i.e., has a valid API key).
    /// </summary>
    public bool IsAvailable => !string.IsNullOrEmpty(_apiKey);

    /// <summary>
    ///     Whether Steam couldn't be reached at all (e.g. a DNS failure), as opposed to Steam answering with an error.
    /// </summary>
    public static bool IsConnectionError(Exception exception) =>
        exception is HttpRequestException { StatusCode: null };

    /// <summary>
    ///     Sends a GET request, again up to <see cref="MaxRetries" /> times when Steam can't be reached or limits the
    ///     rate. The wait doubles each time.
    /// </summary>
    private async Task<HttpResponseMessage> GetWithRetry(string url)
    {
        var attempt = 0;
        while (true)
        {
            try
            {
                var response = await _httpClient.GetAsync(url).NoContext();
                if (response.StatusCode != HttpStatusCode.TooManyRequests || attempt >= MaxRetries)
                    return response;

                response.Dispose();
            }
            catch (HttpRequestException e) when (IsConnectionError(e) && attempt < MaxRetries)
            {
                // mostly a short DNS failure: tried again below
            }

            await Task.Delay(_retryDelay * (1 << attempt)).NoContext();
            attempt++;
        }
    }

    /// <summary>
    ///     Retrieves profile data for a given Steam ID.
    /// </summary>
    public async Task<PlayerSummariesResponse?> GetPlayerSummaries(string steamId)
    {
        lock (_summariesSaveLock)
        {
            if (_playerSummariesCache.TryGetValue(steamId, out var cachedResponse))
            {
                CacheHits.WithLabels("Summaries").Observe(1);
                return cachedResponse;
            }
        }

        CacheMisses.WithLabels("Summaries").Observe(1);

        var url = BaseUrl + GetPlayerSummariesPath + "?key=" + _apiKey + "&steamids=" + steamId;
        using var response = await GetWithRetry(url).NoContext();
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var reader = new StreamReader(stream);
        await using var jsonReader = new JsonTextReader(reader);

        var serializer = new JsonSerializer();
        var data = serializer.Deserialize<PlayerSummariesResponse>(jsonReader);

        if (data?.Response.Players == null || data.Response.Players.Length == 0)
            return null;

        lock (_summariesSaveLock)
            _playerSummariesCache.Set(steamId, data);

        return data;
    }

    /// <summary>
    ///     Retrieves player statistics for a given Steam ID for the game with App ID 1422130 (SimRail).
    /// </summary>
    public async Task<PlayerStatsResponse?> GetPlayerStats(string steamId)
    {
        lock (_statsSaveLock)
        {
            if (_playerStatsCache.TryGetValue(steamId, out var cachedResponse))
            {
                CacheHits.WithLabels("Stats").Observe(1);
                return cachedResponse;
            }
        }

        CacheMisses.WithLabels("Stats").Observe(1);

        var url = BaseUrl + GetUserStatsForGamePath + "?appid=" + AppId + "&key=" + _apiKey + "&steamid=" + steamId;
        using var response = await GetWithRetry(url).NoContext();
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var reader = new StreamReader(stream);
        await using var jsonReader = new JsonTextReader(reader);

        var serializer = new JsonSerializer();
        var data = serializer.Deserialize<PlayerStatsResponse>(jsonReader);

        if (data?.PlayerStats == null)
            return null;

        lock (_statsSaveLock)
            _playerStatsCache.Set(steamId, data);

        return data;
    }

    /// <summary>
    ///     Resolves a custom profile URL name (steamcommunity.com/id/&lt;name&gt;) to a Steam ID.
    /// </summary>
    /// <returns>The 64-bit Steam ID, or null when no profile has that name.</returns>
    public async Task<string?> ResolveVanityUrl(string vanityName)
    {
        var key = vanityName.ToLowerInvariant();
        lock (_vanityUrlCache)
        {
            if (_vanityUrlCache.TryGetValue(key, out var cached))
            {
                CacheHits.WithLabels("VanityUrl").Observe(1);
                return cached.Length == 0 ? null : cached;
            }
        }

        CacheMisses.WithLabels("VanityUrl").Observe(1);

        var url = BaseUrl + ResolveVanityUrlPath + "?key=" + _apiKey + "&url_type=1&vanityurl=" +
                  Uri.EscapeDataString(vanityName);
        using var response = await GetWithRetry(url).NoContext();
        response.EnsureSuccessStatusCode();

        var data = JsonConvert.DeserializeObject<ResolveVanityUrlResponse>(await response.Content.ReadAsStringAsync());
        // success 1 = found, 42 = no match
        var steamId = data?.Response.Success == 1 ? data.Response.SteamId : null;

        lock (_vanityUrlCache)
            _vanityUrlCache.Set(key, steamId ?? "");

        return steamId;
    }
}
