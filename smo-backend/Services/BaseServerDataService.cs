using SMOBackend.Models;
using SMOBackend.Utils;

namespace SMOBackend.Services;

/// <summary>
/// Delegate for data received event.
/// </summary>
public record PerServerData<T>(string ServerCode, T Data);

/// <summary>
/// Base class for data services that fetch data for each server.
/// </summary>
public abstract class BaseServerDataService<T>(
    string serviceId,
    ILogger<BaseServerDataService<T>> logger,
    IServiceScopeFactory scopeFactory,
    ServerDataService serverDataService)
    : BaseDataService<Dictionary<string, T>>(serviceId, logger, scopeFactory) where T : class?
{
    private readonly IServiceScopeFactory _scopeFactory = scopeFactory;
    private readonly string _serviceId = serviceId;

    private protected virtual TimeSpan DelayBetweenServers => TimeSpan.Zero;

    /// <summary>
    ///     The latest data received from the service for a specific server, or null if there is none (yet).
    /// </summary>
    public T? this[string serverCode] => Data?.GetValueOrDefault(serverCode);

    /// <inheritdoc />
    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        await base.StartAsync(cancellationToken);

        serverDataService.DataReceived += OnServerDataReceived;
    }

    private async void OnServerDataReceived(ServerStatus[] data)
    {
        try
        {
            if (data.Length == 0 || Data == null)
                return;

            var tasks = new List<Task>();

            // servers that are switched off may have no valid data (their time is -1), so they'd be retried on every update
            foreach (var serverCode in data.Where(server => server.IsActive).Select(server => server.ServerCode))
            {
                if (Data.ContainsKey(serverCode)) continue;

                logger.LogInformation("Fetching data for new server: {ServerCode}", serverCode);

                var task = Task.Run(async () =>
                {
                    try
                    {
                        var serverData = await FetchServerData(serverCode, CancellationToken.None).NoContext();
                        lock (Data)
                        {
                            Data[serverCode] = serverData;
                        }

                        OnPerServerDataReceived(new(serverCode, serverData));
                        logger.LogInformation("Data fetched for server: {ServerCode}", serverCode);
                    }
                    catch (Exception ex)
                    {
                        logger.LogError(ex, "Error fetching data for server: {ServerCode}", serverCode);
                    }
                });

                tasks.Add(task);
            }

            if (tasks.Count > 0)
            {
                await Task.WhenAll(tasks);
            }
        }
        catch (Exception e)
        {
            logger.LogError(e, "Error processing server data");
        }
    }

    /// <inheritdoc />
    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        serverDataService.DataReceived -= OnServerDataReceived;

        await base.StopAsync(cancellationToken);
    }

    /// <summary>
    /// Event that is triggered when new data is received for a specific server.
    /// </summary>
    public event DataReceivedEventHandler<PerServerData<T>>? PerServerDataReceived;

    /// <summary>
    /// Emits an event when data is received for a specific server.
    /// </summary>
    protected virtual void OnPerServerDataReceived(PerServerData<T> data) => PerServerDataReceived?.Invoke(data);

    private protected override Task WriteStats(int time, CancellationToken stoppingToken) =>
        _scopeFactory.LogStat(_serviceId, time, stoppingToken);

    private protected override async Task<Dictionary<string, T>> FetchData(CancellationToken stoppingToken)
    {
        if (serverDataService.Data == null)
        {
            logger.LogWarning("Server data is not available yet, waiting...");
            await serverDataService.FirstDataReceived.WaitAsync(stoppingToken);
            logger.LogInformation("Server data is now available");
        }

        var result = new Dictionary<string, T>();

        if (DelayBetweenServers == TimeSpan.Zero)
        {
            // Process in parallel
            var fetchTasks = new Dictionary<string, Task<T>>();

            foreach (var serverCode in serverDataService.Data!.Select(server => server.ServerCode))
                fetchTasks[serverCode] = FetchAndEmit(serverCode);

            try
            {
                await Task.WhenAll(fetchTasks.Values);
            }
            catch (Exception) when (!stoppingToken.IsCancellationRequested)
            {
                // handled per server below
            }

            stoppingToken.ThrowIfCancellationRequested();

            var previousData = Data;

            foreach (var (serverCode, task) in fetchTasks)
            {
                if (task.IsCompletedSuccessfully)
                {
                    result.Add(serverCode, task.Result);
                    continue;
                }

                // reading Exception marks it as observed (it was reported as an unobserved task exception before)
                var error = task.Exception?.GetBaseException();

                KeepLastData(result, previousData, serverCode, error?.Message ?? "canceled");
            }

            // nothing new at all (e.g. the SimRail API is down): skip this run like before (null = failed fetch)
            if (fetchTasks.Count > 0 && fetchTasks.Values.All(t => !t.IsCompletedSuccessfully))
                return null!;

            async Task<T> FetchAndEmit(string serverCode)
            {
                var data = await FetchServerData(serverCode, stoppingToken);
                // Emit the event when this specific server's data is fetched
                OnPerServerDataReceived(new(serverCode, data));
                return data;
            }
        }
        else
        {
            // Process sequentially with delay
            var previousData = Data;
            var servers = serverDataService.Data!;
            var failedCount = 0;

            foreach (var serverCode in servers.Select(server => server.ServerCode))
            {
                try
                {
                    var data = await FetchServerData(serverCode, stoppingToken);
                    result.Add(serverCode, data);
                    OnPerServerDataReceived(new(serverCode, data));
                }
                catch (Exception e) when (!stoppingToken.IsCancellationRequested)
                {
                    failedCount++;
                    KeepLastData(result, previousData, serverCode, e.Message);
                }

                await Task.Delay(DelayBetweenServers, stoppingToken);
            }

            // nothing new at all (e.g. the SimRail API is down): skip this run (null = failed fetch)
            if (servers.Length > 0 && failedCount == servers.Length)
                return null!;
        }

        return result;
    }

    /// <summary>
    /// One failing server must not stop the update of the others: keeps its last data, if there is any.
    /// </summary>
    private void KeepLastData(Dictionary<string, T> result, Dictionary<string, T>? previousData, string serverCode,
        string error)
    {
        logger.LogWarning("Failed to fetch {ServiceId} data for server {ServerCode}, keeping its last data: {Message}",
            _serviceId, serverCode, error);

        if (previousData == null) return;

        T? previous;
        lock (previousData)
            previous = previousData.GetValueOrDefault(serverCode);

        if (previous != null)
            result.Add(serverCode, previous);
    }

    /// <summary>
    /// Fetch data for a specific server.
    /// </summary>
    /// <param name="serverCode">The server code to fetch data for.</param>
    /// <param name="stoppingToken">The cancellation token.</param>
    protected abstract Task<T> FetchServerData(string serverCode, CancellationToken stoppingToken);
}
