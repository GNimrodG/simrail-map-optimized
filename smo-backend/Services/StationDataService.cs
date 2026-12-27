using Prometheus;
using SMOBackend.Models;
using SMOBackend.Services.ApiClients;

namespace SMOBackend.Services;

public class StationDataService(
    ILogger<StationDataService> logger,
    IServiceScopeFactory scopeFactory,
    ServerDataService serverDataService,
    SimrailApiClient apiClient) : BaseServerDataService<Station[]>("STATION", logger, scopeFactory, serverDataService)
{
    protected override TimeSpan FetchInterval => TimeSpan.FromSeconds(5);

    private readonly DispatcherSessionTracker _dispatcherSessions =
        new(Path.Combine(AppContext.BaseDirectory, "data", "stations", "dispatcher-sessions.json"));

    /// <inheritdoc />
    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        try
        {
            if (_dispatcherSessions.Load(DateTime.UtcNow))
                logger.LogInformation("Loaded the dispatcher sessions of before the restart");
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Failed to load the dispatcher sessions");
        }

        await base.StartAsync(cancellationToken);
    }

    /// <inheritdoc />
    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);

        try
        {
            _dispatcherSessions.Save(DateTime.UtcNow);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Failed to save the dispatcher sessions");
        }
    }

    protected override async Task<Station[]> FetchServerData(string serverCode, CancellationToken stoppingToken)
    {
        var stations = await apiClient.GetStationsAsync(serverCode, stoppingToken);

        try
        {
            _dispatcherSessions.Apply(serverCode, stations, DateTime.UtcNow);
        }
        catch (Exception e)
        {
            // the file can't be written: the stations are still good
            logger.LogWarning(e, "Failed to keep the dispatcher sessions of {ServerCode}", serverCode);
        }

        return stations;
    }

    protected override void OnPerServerDataReceived(PerServerData<Station[]> data)
    {
        base.OnPerServerDataReceived(data);

        StationCountGauge.WithLabels(data.ServerCode).Set(data.Data.Length);
        PlayerStationCountGauge.WithLabels(data.ServerCode)
            .Set(data.Data.Count(station => station.DispatchedBy.Length > 0));
    }

    private static readonly Gauge StationCountGauge = Metrics
        .CreateGauge("smo_station_count", "Number of stations on the server", "server");

    private static readonly Gauge PlayerStationCountGauge = Metrics
        .CreateGauge("smo_player_station_count", "Number of stations on the server that are controlled by a player",
            "server");
}