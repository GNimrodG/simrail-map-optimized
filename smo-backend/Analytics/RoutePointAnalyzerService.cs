using System.Collections.Concurrent;
using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using NetTopologySuite;
using NetTopologySuite.Geometries;
using NetTopologySuite.IO;
using NetTopologySuite.LinearReferencing;
using NetTopologySuite.Simplify;
using Npgsql;
using Prometheus;
using SMOBackend.Data;
using SMOBackend.Models.Entity;
using SMOBackend.Models.Trains;
using SMOBackend.Services;
using SMOBackend.Utils;

// ReSharper disable FormatStringProblem

namespace SMOBackend.Analytics;

/// <summary>
///     Represents a group of route points with the same RouteId, RunId, and TrainId.
/// </summary>
/// <param name="RouteId">The route identifier</param>
/// <param name="RunId">The run identifier</param>
/// <param name="TrainId">The train identifier</param>
public record RoutePointGroup(string RouteId, string RunId, string TrainId);

/// <summary>
/// Service for analyzing route points with optimized performance for high-throughput scenarios.
/// </summary>
/// <remarks>
/// This service processes train location data, creates route points, and performs cleanup operations.
/// </remarks>
public partial class RoutePointAnalyzerService : IHostedService
{
    /// <summary>
    ///     Prometheus gauge for monitoring route point queue size.
    /// </summary>
    private static readonly Gauge RoutePointQueueGauge = Metrics
        .CreateGauge("smo_route_point_queue", "Number of items in the route point queue");

    /// <summary>
    ///     Prometheus counter for processed route points.
    /// </summary>
    private static readonly Counter ProcessedPointsCounter = Metrics
        .CreateCounter("smo_route_points_processed_total", "Total number of route points processed");

    /// <summary>
    ///     Prometheus histogram for processing time tracking.
    /// </summary>
    private static readonly Histogram ProcessingTimeHistogram = Metrics
        .CreateHistogram("smo_route_point_processing_duration_seconds", "Time spent processing route points");

    /// <summary>
    ///     Cache for active train run IDs to avoid repeated database queries.
    /// </summary>
    private readonly ConcurrentDictionary<string, DateTime> _activeTrainCache = new();

    /// <summary>
    ///     The latest previous and next signal of each run, to set on its route points that have none.
    /// </summary>
    private readonly ConcurrentDictionary<RoutePointGroup, (string PrevSignal, string NextSignal)>
        _pendingSignalBackfills = new();

    /// <summary>
    ///     Cleanup interval for old route lines in hours.
    /// </summary>
    /// <remarks>
    ///     This value can be configured via the environment variable ROUTE_POINT_CLEANUP_INTERVAL_HOURS. Defaults to 72 hours (3 days).
    /// </remarks>
    private readonly int _cleanupIntervalHours = StdUtils.GetEnvVar("ROUTE_POINT_CLEANUP_INTERVAL_HOURS", 72);

    /// <summary>
    ///     Logger instance for this service.
    /// </summary>
    private readonly ILogger<RoutePointAnalyzerService> _logger;

    /// <summary>
    ///     Maximum batch size for database operations (trains per nearest-point query, points per insert).
    /// </summary>
    /// <remarks>
    ///     This value can be configured via the environment variable ROUTE_POINT_MAX_BATCH_SIZE. Defaults to 500.
    /// </remarks>
    private readonly int _maxBatchSize = StdUtils.GetEnvVar("ROUTE_POINT_MAX_BATCH_SIZE", 500);

    /// <summary>
    ///     Minimum distance between route points in meters to avoid duplicate entries.
    /// </summary>
    /// <remarks>
    ///     This value can be configured via the environment variable ROUTE_POINT_MIN_DISTANCE_METERS. Defaults to 100 meters.
    /// </remarks>
    private readonly double _minDistance = StdUtils.GetEnvVar("ROUTE_POINT_MIN_DISTANCE_METERS", 100.0);

    /// <summary>
    ///     Distance between consecutive route points in meters above which a route line is split into segments.
    /// </summary>
    /// <remarks>
    ///     This value can be configured via the environment variable ROUTE_POINT_MAX_GAP_METERS. Defaults to 1000 meters:
    ///     with a point every 5 s, normal driving puts points up to ~700 m apart, bigger gaps are missing data or a train
    ///     moved (a lower value split the lines of fast trains into hundreds of segments, most of them then cleaned up).
    /// </remarks>
    private readonly double _maxGapDistance = StdUtils.GetEnvVar("ROUTE_POINT_MAX_GAP_METERS", 1000.0);

    /// <summary>
    ///     Queue processor for handling train data asynchronously.
    /// </summary>
    private readonly QueueProcessor<Dictionary<string, Train[]>> _queueProcessor;

    /// <summary>
    ///     Service scope factory for creating database contexts.
    /// </summary>
    private readonly IServiceScopeFactory _scopeFactory;

    /// <summary>
    ///     Signal analyzer service for determining signal connections.
    /// </summary>
    private readonly SignalAnalyzerService _signalAnalyzerService;

    /// <summary>
    ///     Train data service for receiving live train updates.
    /// </summary>
    private readonly TrainDataService _trainDataService;

    private HashSet<string>? _allowedServers;

    /// <summary>
    ///     Cancellation token source for coordinating service shutdown.
    /// </summary>
    private readonly CancellationTokenSource _cancellationTokenSource;

    /// <summary>
    ///     Its token, kept apart: background work may still read it after StopAsync disposed the source.
    /// </summary>
    private readonly CancellationToken _stoppingToken;

    /// <summary>
    ///     Background task for cleaning old route lines.
    /// </summary>
    private Task? _cleanOldLines;

    /// <summary>
    ///     Background task for cleaning route lines with gaps and too many points.
    /// </summary>
    private Task? _cleanRouteLinesTask;

    private TimedFunction? _signalLineGeneratorTask;

    /// <inheritdoc cref="RoutePointAnalyzerService" />
    public RoutePointAnalyzerService(ILogger<RoutePointAnalyzerService> logger,
        IServiceScopeFactory scopeFactory,
        TrainDataService trainDataService,
        SignalAnalyzerService signalAnalyzerService)
    {
        _logger = logger;
        _scopeFactory = scopeFactory;
        _trainDataService = trainDataService;
        _signalAnalyzerService = signalAnalyzerService;
        _cancellationTokenSource = new();
        _stoppingToken = _cancellationTokenSource.Token;
        _queueProcessor = new(logger,
            ProcessTrainData,
            RoutePointQueueGauge);
        _playableArea = new(ComputePlayableArea, PlayableAreaCacheDuration);
    }

    /// <inheritdoc />
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (StdUtils.GetEnvVar("ROUTE_POINT_ANALYZER_DISABLED", false))
        {
            _logger.LogInformation(
                "Route point analyzer service is disabled (unset ROUTE_POINT_ANALYZER_DISABLED=true to enable)");
            return Task.CompletedTask;
        }

        _logger.LogInformation("Starting route point analyzer service...");

        // Initialize allowed servers from environment variable
        var allowedServersEnv = StdUtils.GetEnvVar("ROUTE_POINT_ANALYZER_ALLOWED_SERVERS", "");
        if (!string.IsNullOrEmpty(allowedServersEnv))
        {
            _allowedServers = [..allowedServersEnv.Split(',').Select(s => s.Trim())];
            _logger.LogInformation("Allowed servers for route point analyzer: {AllowedServers}",
                string.Join(", ", _allowedServers));
        }

        _trainDataService.DataReceived += OnTrainDataReceived;
        _signalAnalyzerService.SignalChanged += OnSignalChanged;

        // Start tasks for periodic cleanup
        _cleanRouteLinesTask = Task.Run(() => CleanRouteLines(_stoppingToken), cancellationToken);
        _cleanOldLines = Task.Run(() => CleanOldLines(_stoppingToken), cancellationToken);
        _signalLineGeneratorTask = new(GenerateSignalLines, TimeSpan.FromHours(1));

        // Run on startup
        GenerateSignalLines();
        // in the background, so even the first visitor after a restart doesn't wait for the playable area
        _ = _playableArea.StartRefresh();

        _logger.LogInformation("Started route point analyzer service");

        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public async Task StopAsync(CancellationToken cancellationToken)
    {
        _logger.LogInformation("Stopping route point analyzer service...");
        await _cancellationTokenSource.CancelAsync();

        _trainDataService.DataReceived -= OnTrainDataReceived;
        _signalAnalyzerService.SignalChanged -= OnSignalChanged;
        _signalLineGeneratorTask?.Dispose();
        _queueProcessor.ClearQueue();

        // Wait for tasks to complete
        await Task.WhenAll(_cleanRouteLinesTask!, _cleanOldLines!);
        _cancellationTokenSource.Dispose();

        _logger.LogInformation("Stopped route point analyzer service");
    }

    /// <summary>
    ///     Runs every hour and generates signal lines by merging route lines between unique signal pairs and storing them in
    ///     the database.
    /// </summary>
    private void GenerateSignalLines() => _ = GenerateSignalLinesAsync(); // it handles its errors

    private async Task GenerateSignalLinesAsync()
    {
        try
        {
            var stopwatch = Stopwatch.StartNew();
            using var scope = _scopeFactory.CreateScope();
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            var uniqueSignalLines = await context.RoutePoints.GroupBy(rp => new { rp.PrevSignal, rp.NextSignal })
                .Select(g => new { g.Key.PrevSignal, g.Key.NextSignal, Count = g.Count() })
                .Where(g => g.PrevSignal != null && g.NextSignal != null && g.PrevSignal != g.NextSignal && g.Count > 1)
                .ToListAsync();

            var signalLineKeys = uniqueSignalLines.Select(s => $"{s.PrevSignal}-{s.NextSignal}").Distinct().ToList();

            var storedSignalLines = await context.SignalLines
                .Where(s => signalLineKeys.Contains(s.PrevSignal + "-" + s.NextSignal)).ToListAsync();

            foreach (var signalLine in uniqueSignalLines)
            {
                // a finalized line is the track itself: the trains' route points don't change it
                if (storedSignalLines.Any(s => s.Finalized && s.PrevSignal == signalLine.PrevSignal &&
                                               s.NextSignal == signalLine.NextSignal))
                    continue;

                var routeLines = await GetFilteredRouteLines(
                    "WHERE prev_signal = @prevSignalId AND next_signal = @nextSignalId",
                    [new("@prevSignalId", signalLine.PrevSignal), new("@nextSignalId", signalLine.NextSignal)],
                    10);

                if (routeLines.Length < 1) continue;

                var result = routeLines.Length == 1
                    ? (LineString)new WKTReader(NtsGeometryServices.Instance).Read(routeLines[0])
                    : MergeByProjectionSort(routeLines);

                SignalLine? storedLine = null;

                if (storedSignalLines.Any(s =>
                        s.PrevSignal == signalLine.PrevSignal && s.NextSignal == signalLine.NextSignal))
                {
                    storedLine = await context.SignalLines.FindAsync(signalLine.PrevSignal, signalLine.NextSignal);

                    if (storedLine != null)
                        result = MergeByProjectionSort([storedLine.Line.AsText(), result.AsText()]);
                }

                if (storedLine is null)
                {
                    storedLine = new()
                    {
                        PrevSignal = signalLine.PrevSignal,
                        NextSignal = signalLine.NextSignal
                    };
                    context.SignalLines.Add(storedLine);
                }

                storedLine.Line = result;
            }

            var updatedCount = await context.SaveChangesAsync();
            stopwatch.Stop();
            LogUpdatedCountSignalLines(updatedCount, stopwatch.ElapsedMilliseconds);
            await _scopeFactory.LogStat("SIGNALLINE", (int)stopwatch.ElapsedMilliseconds);
        }
        catch (Exception e)
        {
            _logger.LogError(e, "Error generating signal lines");
        }
    }

    private void OnSignalChanged(SignalAnalyzerService.SignalChangeData data)
    {
        // Backfill the past route points signal data if it was null
        if (data.PrevSignalId is null || data.CurrentSignalId is null) return;

        // the event fires for every train with a signal on every tick, a query per event used a connection per train
        // and exhausted the database's connections, so they're collected and applied in one query per tick
        _pendingSignalBackfills[new(data.Train.TrainNoLocal, data.Train.RunId, data.Train.Id)] =
            (data.PrevSignalId, data.CurrentSignalId);
    }

    /// <summary>
    ///     Sets the signals collected by <see cref="OnSignalChanged" /> on the route points of each run that have none.
    /// </summary>
    private async Task BackfillRoutePointSignals(SmoContext context)
    {
        var backfills = new List<(RoutePointGroup Run, string PrevSignal, string NextSignal)>();
        foreach (var run in _pendingSignalBackfills.Keys)
            if (_pendingSignalBackfills.TryRemove(run, out var signals))
                backfills.Add((run, signals.PrevSignal, signals.NextSignal));

        if (backfills.Count == 0) return;

        try
        {
            var updatedCount = 0;

            // a single UPDATE: loading and saving the rows raced with the route point cleanup deleting them
            // (DbUpdateConcurrencyException), rows deleted in the meantime are now simply not updated
            foreach (var batch in backfills.Chunk(_maxBatchSize))
                updatedCount += await context.Database.ExecuteSqlRawAsync(
                    """
                    UPDATE route_points rp
                    SET prev_signal = b.prev_signal, next_signal = b.next_signal
                    FROM unnest(@routeIds, @runIds, @trainIds, @prevSignals, @nextSignals)
                        AS b(route_id, run_id, train_id, prev_signal, next_signal)
                    WHERE rp.route_id = b.route_id AND rp.run_id = b.run_id AND rp.train_id = b.train_id
                      AND rp.prev_signal IS NULL AND rp.next_signal IS NULL
                    """,
                    new NpgsqlParameter("@routeIds", batch.Select(b => b.Run.RouteId).ToArray()),
                    new NpgsqlParameter("@runIds", batch.Select(b => b.Run.RunId).ToArray()),
                    new NpgsqlParameter("@trainIds", batch.Select(b => b.Run.TrainId).ToArray()),
                    new NpgsqlParameter("@prevSignals", batch.Select(b => b.PrevSignal).ToArray()),
                    new NpgsqlParameter("@nextSignals", batch.Select(b => b.NextSignal).ToArray()));

            if (updatedCount > 0) LogBackfilledRoutePointSignals(updatedCount, backfills.Count);
        }
        catch (Exception e)
        {
            _logger.LogError(e, "Error updating route points for signal changes");
        }
    }

    /// <summary>
    /// Cleans up route lines with less than 20 points and route lines with gaps.
    /// </summary>
    /// <remarks>
    /// This method runs every hour and performs both cleanup tasks in the same thread.
    /// It uses a periodic timer to wait for the next tick.
    /// Optimized with bulk operations and batch processing.
    /// </remarks>
    private async Task CleanRouteLines(CancellationToken cancellationToken)
    {
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
            do
            {
                try
                {
                    using var scope = _scopeFactory.CreateScope();
                    await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

                    _logger.LogInformation("Cleaning route lines...");
                    await CleanRouteLineGaps(context, cancellationToken);
                    await CleanTooManyLines(context, cancellationToken);
                    _logger.LogInformation("Cleaning route lines completed");
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger.LogError(ex, "Error cleaning route lines");
                }
            } while (await timer.WaitForNextTickAsync(cancellationToken));
        }
        catch (OperationCanceledException)
        {
            _logger.LogInformation("Cleaning route lines task was canceled");
        }
        catch (Exception ex)
        {
            _logger.LogCritical(ex, "Error in route point analyzer service");
        }
    }

    /// <summary>
    ///     Optimized route line gap cleaning with bulk operations and improved caching.
    /// </summary>
    private async Task CleanRouteLineGaps(SmoContext context, CancellationToken cancellationToken)
    {
        try
        {
            // Get active trains from cache first, then from service
            var now = DateTime.UtcNow;
            var activeTrainKeys = _activeTrainCache
                .Where(kvp => now - kvp.Value < TimeSpan.FromMinutes(10))
                .Select(kvp => kvp.Key)
                .ToHashSet();

            if (activeTrainKeys.Count == 0)
            {
                await _trainDataService.FirstDataReceived.WaitAsync(cancellationToken);
                var activeTrains = _trainDataService.Data ?? [];
                activeTrainKeys = [.. activeTrains.Values
                    .SelectMany(trains => trains)
                    .Select(train => train.RunId)];

                // Update cache
                foreach (var runId in activeTrainKeys) _activeTrainCache.TryAdd(runId, now);
            }

            // Use compiled query for better performance
            var routePointGroups = await context.RoutePoints
                .Where(rp => !rp.RunId.Contains("_seg"))
                .GroupBy(rp => new { rp.RouteId, rp.RunId, rp.TrainId })
                .Select(g => new { g.Key.RouteId, g.Key.RunId, g.Key.TrainId, Count = g.Count() })
                .Where(g => g.Count > 1)
                .ToListAsync(cancellationToken);

            // Convert to records after materialization
            var routePointGroupRecords = routePointGroups
                .Select(g => new RoutePointGroup(g.RouteId, g.RunId, g.TrainId))
                .ToList();

            // Filter out active trains and process in batches
            var inactiveGroups = routePointGroupRecords
                .Where(g => !activeTrainKeys.Contains(g.RunId))
                .ToList();

            var splitCounter = 0;
            const int batchSize = 50; // Process in smaller batches to avoid memory issues

            for (var i = 0; i < inactiveGroups.Count; i += batchSize)
            {
                var batch = inactiveGroups.Skip(i).Take(batchSize);
                var (pointsToAdd, pointsToRemove, batchSplitCount) =
                    await ProcessRouteLineBatch(context, batch, cancellationToken);

                if (pointsToRemove.Count > 0)
                {
                    // Use bulk operations for better performance
                    await context.Database.ExecuteSqlRawAsync(
                        "DELETE FROM route_points WHERE id = ANY(@ids)",
                        [new NpgsqlParameter("@ids", pointsToRemove.Select(p => p.Id).ToArray())],
                        cancellationToken);

                    await context.RoutePoints.AddRangeAsync(pointsToAdd, cancellationToken);
                    await context.SaveChangesAsync(cancellationToken);

                    // Clear the ChangeTracker to release memory
                    context.ChangeTracker.Clear();
                }

                splitCounter += batchSplitCount;
            }

            _logger.LogInformation("Split {Count} route lines with gaps", splitCounter);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Error splitting route lines with gaps");
        }
    }

    /// <summary>
    ///     Processes a batch of route lines for gap splitting with optimized memory usage.
    /// </summary>
    private async Task<(List<RoutePoint> PointsToAdd, List<RoutePoint> PointsToRemove, int SplitCount)>
        ProcessRouteLineBatch(
            SmoContext context,
            IEnumerable<RoutePointGroup> routePointGroups,
            CancellationToken cancellationToken)
    {
        var pointsToAdd = new List<RoutePoint>();
        var pointsToRemove = new List<RoutePoint>();
        var splitCounter = 0;

        foreach (var routePoint in routePointGroups)
        {
            var points = await context.RoutePoints
                .Where(rp => rp.RouteId == routePoint.RouteId &&
                             rp.RunId == routePoint.RunId &&
                             rp.TrainId == routePoint.TrainId)
                .OrderBy(p => p.CreatedAt)
                .ToListAsync(cancellationToken);

            if (points.Count <= 1) continue;

            var segments = SplitPointsAtGaps(points, _maxGapDistance);

            if (segments.Count is <= 1 or > 999) continue;

            _logger.LogInformation("Splitting route line {Id} into {SegmentCount} segments",
                $"{routePoint.RouteId}:{routePoint.RunId}:{routePoint.TrainId}",
                segments.Count);

            pointsToRemove.AddRange(points);

            for (var segmentIndex = 0; segmentIndex < segments.Count; segmentIndex++)
            {
                var segment = segments[segmentIndex];
                var newRunId = $"{routePoint.RunId}_seg{segmentIndex:00}";

                pointsToAdd.AddRange(segment.Select(point =>
                    new RoutePoint(routePoint.RouteId, newRunId, routePoint.TrainId, point.Point,
                            point.InsidePlayArea, point.NextSignal, point.PrevSignal, point.ServerCode)
                        { CreatedAt = point.CreatedAt }));
            }

            splitCounter++;
        }

        return (pointsToAdd, pointsToRemove, splitCounter);
    }

    /// <summary>
    /// Splits a list of route points into segments at gap points.
    /// </summary>
    /// <param name="points">The ordered list of route points</param>
    /// <param name="maxGapDistance">Maximum allowed distance between consecutive points</param>
    /// <returns>List of point segments</returns>
    internal static List<List<RoutePoint>> SplitPointsAtGaps(List<RoutePoint> points, double maxGapDistance)
    {
        var segments = new List<List<RoutePoint>>();
        var currentSegment = new List<RoutePoint>();

        for (var i = 0; i < points.Count; i++)
        {
            var currentPoint = points[i];

            if (i == 0)
            {
                currentSegment.Add(currentPoint);
                continue;
            }

            var previousPoint = points[i - 1];
            var distance = currentPoint.Point.HaversineDistance(previousPoint.Point);

            if (distance > maxGapDistance)
            {
                if (currentSegment.Count > 1) segments.Add(currentSegment);
                currentSegment = [currentPoint];
            }
            else
            {
                currentSegment.Add(currentPoint);
            }
        }

        if (currentSegment.Count > 1) segments.Add(currentSegment);

        return segments;
    }

    /// <summary>
    ///     Optimized cleanup of route lines with bulk delete operations.
    /// </summary>
    private async Task CleanTooManyLines(SmoContext context, CancellationToken cancellationToken)
    {
        try
        {
            _logger.LogInformation("Removing route lines with too many points...");

            // Keeps the 3 latest runs of each route, with all the segments of a run split at gaps counted as one run
            // (ranking the segments separately kept only the last 3 segments of a split run), and never deletes a run
            // still in progress: the same route runs on several servers at once, deleting the 4th+ of those hourly
            // cut off the start of their lines
            const string sql = """
                               WITH route_rankings AS (
                                   SELECT route_id, split_part(run_id, '_seg', 1) AS base_run_id, train_id,
                                          MAX(created_at) AS latest,
                                          ROW_NUMBER() OVER (PARTITION BY route_id ORDER BY MAX(created_at) DESC) as rn
                                   FROM route_points
                                   GROUP BY route_id, split_part(run_id, '_seg', 1), train_id
                               )
                               DELETE FROM route_points rp
                               USING route_rankings r
                               WHERE r.rn > 3
                                 AND r.latest < now() - interval '10 minutes'
                                 AND rp.route_id = r.route_id
                                 AND rp.train_id = r.train_id
                                 AND split_part(rp.run_id, '_seg', 1) = r.base_run_id
                               """;

            var deletedCount = await context.Database.ExecuteSqlRawAsync(sql, cancellationToken);
            _logger.LogInformation("Removed {Count} old route lines", deletedCount);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Error cleaning route lines with too many points");
        }
    }

    /// <summary>
    /// Cleans up line routes older than the configured cleanup interval hours.
    /// </summary>
    /// <remarks>
    /// This method runs every 24 hours and removes line routes older than the configured cleanup interval.
    /// Optimized with bulk delete operations.
    /// </remarks>
    private async Task CleanOldLines(CancellationToken cancellationToken)
    {
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromHours(24));
            do
            {
                try
                {
                    using var scope = _scopeFactory.CreateScope();
                    await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

                    // background maintenance that scans the whole table: while the other startup jobs keep the
                    // database busy it can take longer than the default command timeout, and nothing waits on it
                    context.Database.SetCommandTimeout(TimeSpan.FromMinutes(5));

                    _logger.LogInformation("Removing route lines older than {CleanupIntervalHours} hours...",
                        _cleanupIntervalHours);

                    var cutoffTime = DateTime.UtcNow.AddHours(-_cleanupIntervalHours);

                    // Use bulk delete with a single SQL statement
                    const string sql = """
                                       WITH old_routes AS (
                                           SELECT route_id, run_id, train_id
                                           FROM route_points
                                           GROUP BY route_id, run_id, train_id
                                           HAVING MAX(created_at) < @cutoffTime
                                       )
                                       DELETE FROM route_points
                                       WHERE (route_id, run_id, train_id) IN (
                                           SELECT route_id, run_id, train_id FROM old_routes
                                       )
                                       """;

                    var deletedCount = await context.Database.ExecuteSqlRawAsync(
                        sql,
                        [new NpgsqlParameter("@cutoffTime", cutoffTime)],
                        cancellationToken);

                    if (deletedCount == 0)
                    {
                        _logger.LogInformation("No route lines older than {CleanupIntervalHours} hours found",
                            _cleanupIntervalHours);
                    }
                    else
                    {
                        _logger.LogInformation("Removed {Count} old route lines", deletedCount);
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger.LogError(ex, "Error cleaning route lines older than {CleanupIntervalHours} hours",
                        _cleanupIntervalHours);
                }
            } while (await timer.WaitForNextTickAsync(cancellationToken));
        }
        catch (OperationCanceledException)
        {
            _logger.LogInformation("Cleaning old lines task was canceled");
        }
        catch (Exception ex)
        {
            _logger.LogCritical(ex, "Error in route point analyzer service");
        }
    }

    /// <summary>
    ///     Handles incoming train data events by queuing them for processing.
    /// </summary>
    private void OnTrainDataReceived(Dictionary<string, Train[]> data)
    {
        try
        {
            LogReceivedTrainDataForServers(data.Count);

            // Update active train cache
            var now = DateTime.UtcNow;
            foreach (var train in data.Values.SelectMany(v => v))
                _activeTrainCache.AddOrUpdate(train.RunId, now, (_, _) => now);

            if (_allowedServers != null)
                // Filter data to only include allowed servers
                data = data.Where(kvp => _allowedServers.Contains(kvp.Key))
                    .ToDictionary(kvp => kvp.Key, kvp => kvp.Value);

            _queueProcessor.Enqueue(data);
        }
        catch (Exception ex)
        {
            _logger.LogCritical(ex, "Error processing train data");
        }
    }

    /// <summary>
    ///     Processes train data: one nearest-point query per batch of trains, then a bulk insert of the new points.
    /// </summary>
    private async Task ProcessTrainData(Dictionary<string, Train[]> data)
    {
        if (data.Count == 0 || data.Values.All(v => v.Length == 0))
        {
            _logger.LogWarning("No train data received");
            return;
        }

        using var _ = ProcessingTimeHistogram.NewTimer();
        _logger.LogInformation("Processing train data...");

        var stopwatch = Stopwatch.StartNew();

        // Filter out trains without location data
        var trainsWithLocation = data.Values
            .SelectMany(v => v)
            .Where(t => t.TrainData.Location != null)
            .ToList();

        var pointsToAdd = new List<RoutePoint>();
        var processedCount = 0;
        var discardedCount = 0;

        using (var scope = _scopeFactory.CreateScope())
        {
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            await BackfillRoutePointSignals(context);

            // a query per train (in parallel) used a connection per train and exhausted the database's connections
            foreach (var trainBatch in trainsWithLocation.Chunk(_maxBatchSize))
            {
                double?[] distances;

                try
                {
                    distances = await GetNearestPointDistances(context, trainBatch);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Error getting the nearest route points of {Count} trains", trainBatch.Length);
                    discardedCount += trainBatch.Length;
                    continue;
                }

                processedCount += trainBatch.Length;

                for (var i = 0; i < trainBatch.Length; i++)
                {
                    // no recent point of this run means the start of a new line
                    if (distances[i] is { } distance && distance < _minDistance)
                    {
                        discardedCount++;
                        continue;
                    }

                    var train = trainBatch[i];
                    pointsToAdd.Add(new(train, _signalAnalyzerService.GetTrainPassedSignalName(train.GetTrainId())));
                }
            }
        }

        if (pointsToAdd.Count > 0) await BulkInsertRoutePoints(pointsToAdd);

        stopwatch.Stop();

        ProcessedPointsCounter.Inc(processedCount);

        _logger.LogInformation(
            "Processed {AddedPoints} added and {DiscardedPoints} discarded route points in {ElapsedMilliseconds} ms",
            pointsToAdd.Count, discardedCount, stopwatch.ElapsedMilliseconds);

        await _scopeFactory.LogStat("ROUTEPOINT", (int)stopwatch.ElapsedMilliseconds);
    }

    /// <summary>
    ///     Optimized bulk insert operation for route points.
    /// </summary>
    private async Task BulkInsertRoutePoints(List<RoutePoint> points)
    {
        using var scope = _scopeFactory.CreateScope();
        await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

        // Process in batches to avoid memory issues
        for (var i = 0; i < points.Count; i += _maxBatchSize)
        {
            var batch = points.Skip(i).Take(_maxBatchSize).ToList();

            context.ChangeTracker.AutoDetectChangesEnabled = false;
            await context.RoutePoints.AddRangeAsync(batch);

            try
            {
                await context.SaveChangesAsync(acceptAllChangesOnSuccess: false);
                context.ChangeTracker.AcceptAllChanges();
            }
            finally
            {
                context.ChangeTracker.AutoDetectChangesEnabled = true;
                context.ChangeTracker.Clear(); // Clear to free memory
            }
        }
    }

    /// <summary>
    ///     Gets the distance of each train to the nearest recent route point of its own run, in a single query.
    /// </summary>
    /// <returns>
    ///     The distances in the order of <paramref name="trains" />, null for a train without a recent route point.
    /// </returns>
    private static async Task<double?[]> GetNearestPointDistances(SmoContext context, Train[] trains)
    {
        const string sql = """
                           SELECT (
                               SELECT MIN(ST_Distance(
                                   ST_Transform(rp.point, 3857),
                                   ST_Transform(ST_SetSRID(ST_MakePoint(t.x, t.y), 4326), 3857)))
                               FROM route_points rp
                               WHERE rp.route_id = t.route_id
                                 AND rp.run_id = t.run_id
                                 AND rp.train_id = t.train_id
                                 AND rp.created_at > @cutoffTime
                           ) AS "Value"
                           FROM unnest(@routeIds, @runIds, @trainIds, @xs, @ys)
                               WITH ORDINALITY AS t(route_id, run_id, train_id, x, y, idx)
                           ORDER BY t.idx
                           """;

        var distances = await context.Database
            .SqlQueryRaw<double?>(sql,
                new NpgsqlParameter("@routeIds", trains.Select(t => t.TrainNoLocal).ToArray()),
                new NpgsqlParameter("@runIds", trains.Select(t => t.RunId).ToArray()),
                new NpgsqlParameter("@trainIds", trains.Select(t => t.Id).ToArray()),
                new NpgsqlParameter("@xs", trains.Select(t => t.TrainData.Location!.X).ToArray()),
                new NpgsqlParameter("@ys", trains.Select(t => t.TrainData.Location!.Y).ToArray()),
                // only the recent points of the run count
                new NpgsqlParameter("@cutoffTime", DateTime.UtcNow.AddMinutes(-10)))
            .ToArrayAsync();

        if (distances.Length != trains.Length)
            throw new InvalidOperationException(
                $"Expected {trains.Length} nearest point distances, got {distances.Length}");

        return distances;
    }

    /// <summary>
    /// Gets the route points for a specific train with optimized queries and caching.
    /// </summary>
    /// <param name="trainNoLocal">The train number in local format</param>
    /// <returns>An array of WKT representations of the route points</returns>
    public async Task<string[]> GetTrainRoutePoints(string trainNoLocal)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            // the latest runs with all their segments (a run split at gaps counts as one run: filtering the segments
            // by their own size hid the shorter segments of a run, leaving holes in the route), and the lines broken
            // at gaps right away: runs are only split once they ended, until then a train SimRail moved back along
            // its route (or missing data) drew a straight line across the map
            const string sql = """
                               WITH valid_runs AS (
                                   SELECT
                                       route_id,
                                       train_id,
                                       split_part(run_id, '_seg', 1) AS base_run_id,
                                       MAX(created_at) as latest
                                   FROM route_points
                                   WHERE route_id = @trainNoLocal
                                   GROUP BY route_id, train_id, split_part(run_id, '_seg', 1)
                                   HAVING COUNT(*) > 20
                                   ORDER BY latest DESC
                                   LIMIT 10
                               ),
                               route_coords AS (
                                   SELECT
                                       rp.route_id,
                                       rp.train_id,
                                       rp.run_id,
                                       ST_X(rp.point) as x,
                                       ST_Y(rp.point) as y,
                                       rp.created_at,
                                       ST_DistanceSphere(rp.point, lag(rp.point) OVER w) AS gap
                                   FROM route_points rp
                                   INNER JOIN valid_runs vr ON rp.route_id = vr.route_id
                                                           AND rp.train_id = vr.train_id
                                                           AND split_part(rp.run_id, '_seg', 1) = vr.base_run_id
                                   WHERE rp.route_id = @trainNoLocal
                                   WINDOW w AS (PARTITION BY rp.train_id, rp.run_id ORDER BY rp.created_at)
                               ),
                               segmented_coords AS (
                                   SELECT *,
                                          SUM(CASE WHEN gap > @maxGapDistance THEN 1 ELSE 0 END)
                                              OVER (PARTITION BY train_id, run_id ORDER BY created_at) AS segment
                                   FROM route_coords
                               )
                               SELECT ST_AsText(ST_MakeLine(ST_Point(x, y) ORDER BY created_at)) as line_wkt
                               FROM segmented_coords
                               GROUP BY route_id, train_id, run_id, segment
                               HAVING COUNT(*) > 1
                               """;

            var results = await context.Database
                .SqlQueryRaw<string>(sql,
                    new NpgsqlParameter("@trainNoLocal", trainNoLocal),
                    new NpgsqlParameter("@maxGapDistance", _maxGapDistance))
                .ToArrayAsync();

            return results;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting route points for train {TrainNoLocal}", trainNoLocal);
            return [];
        }
    }

    /// <summary>
    ///     How long the computed playable area is reused before it's computed again.
    /// </summary>
    private static readonly TimeSpan PlayableAreaCacheDuration = TimeSpan.FromHours(6);

    // computed once for everyone, not as part of a request (a client leaving must not cancel it), see GetPlayableArea
    private readonly SharedRefreshCache<string> _playableArea;

    /// <summary>
    ///     Gets the playable area of the map as GeoJSON: the area within 1 km of the route points recorded outside the
    ///     border station areas. Computed from the route points (so it follows map extensions) at startup and every few
    ///     hours in the background; only a request before the first computation finished waits for it.
    /// </summary>
    /// <param name="cancellationToken">Stops waiting for the first computation, the computation itself goes on.</param>
    /// <returns>A GeoJSON (Multi)Polygon, or null if there are no route points yet.</returns>
    public Task<string?> GetPlayableArea(CancellationToken cancellationToken = default) =>
        _playableArea.GetAsync(cancellationToken);

    /// <summary>
    ///     Computes the playable area, or returns null when there are no route points yet or it failed (the previous
    ///     area is kept then). Only the service stopping cancels it.
    /// </summary>
    private async Task<string?> ComputePlayableArea()
    {
        try
        {
            var stopwatch = Stopwatch.StartNew();
            using var scope = _scopeFactory.CreateScope();
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            // in EPSG:2180 (meters in Poland), the points snapped to a 250 m grid first so the union stays fast
            const string sql = """
                               WITH cells AS (
                                   SELECT DISTINCT ST_SnapToGrid(ST_Transform(point, 2180), 250) AS p
                                   FROM route_points
                                   WHERE inside_play_area
                               )
                               SELECT ST_AsGeoJSON(
                                   ST_SimplifyPreserveTopology(ST_Transform(ST_Union(ST_Buffer(p, 1000, 4)), 4326), 0.0005),
                                   5) AS "Value"
                               FROM cells
                               """;

            var geoJson = (await context.Database.SqlQueryRaw<string?>(sql)
                    .ToArrayAsync(_stoppingToken))
                .FirstOrDefault();

            stopwatch.Stop();
            _logger.LogInformation("Computed the playable area ({Length} bytes) in {ElapsedMilliseconds} ms",
                geoJson?.Length ?? 0, stopwatch.ElapsedMilliseconds);

            // null (no route points yet) isn't cached, the next request tries again
            return geoJson;
        }
        catch (OperationCanceledException) when (_stoppingToken.IsCancellationRequested)
        {
            return null; // the service is stopping
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error computing the playable area");
            return null;
        }
    }

    /// <summary>
    /// Gets the routes with valid lines using optimized query.
    /// </summary>
    public async Task<string[]> GetRoutesWithValidLines()
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            const string sql = """
                               SELECT DISTINCT route_id
                               FROM route_points
                               GROUP BY route_id, train_id, split_part(run_id, '_seg', 1)
                               HAVING COUNT(*) > 20
                               ORDER BY route_id
                               """;

            var routes = await context.Database
                .SqlQueryRaw<string>(sql)
                .ToArrayAsync();

            return routes;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting routes with valid lines");
            return [];
        }
    }

    /// <summary>
    /// Gets the lines for a specific signal with optimized filtering.
    /// </summary>
    public async Task<string[]> GetLinesForSignal(string signalId, int maxLines = 5)
    {
        try
        {
            return await GetFilteredRouteLines(
                "WHERE next_signal = @signalId",
                [new("@signalId", signalId)],
                maxLines);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting lines for signal {SignalId}", signalId);
            return [];
        }
    }

    private static LineString MergeByProjectionSort(
        IEnumerable<string> wktLines,
        double simplifyTolerance = 0.00005, // tune this — see notes below
        int srid = 4326)
    {
        var factory = NtsGeometryServices.Instance.CreateGeometryFactory(srid);
        var reader = new WKTReader(NtsGeometryServices.Instance);

        var lines = wktLines
            .Select(wkt => (LineString)reader.Read(wkt))
            .ToList();

        if (lines.Count == 0) throw new ArgumentException("No lines provided.");
        if (lines.Count == 1) return lines[0];

        // 1. Orient all lines in the same direction
        var refLine = lines.OrderByDescending(l => l.Length).First();
        var (dx, dy) = (
            refLine.EndPoint.X - refLine.StartPoint.X,
            refLine.EndPoint.Y - refLine.StartPoint.Y
        );

        var oriented = lines.Select(line =>
        {
            var vec = (dx: line.EndPoint.X - line.StartPoint.X, dy: line.EndPoint.Y - line.StartPoint.Y);
            return dx * vec.dx + dy * vec.dy < 0
                ? (LineString)line.Reverse()
                : line;
        }).ToList();

        // 2. Build a projection index from the reference line
        var reference = oriented.OrderByDescending(l => l.Length).First();
        var refIdx = new LengthIndexedLine(reference);

        // 3. Dump ALL coordinates from ALL lines, sort by their projected
        //    position along the reference — this is the key ordering step
        var allCoords = oriented
            .SelectMany(l => l.Coordinates)
            .Select(c => (coord: c, t: refIdx.Project(c)))
            .OrderBy(x => x.t)
            .Select(x => x.coord)
            .ToArray();

        // 4. Simplify removes the lateral zigzag while preserving corners
        //    (DP keeps high-deviation points = corners, removes low-deviation = zigzag)
        var raw = factory.CreateLineString(allCoords);
        return (LineString)DouglasPeuckerSimplifier.Simplify(raw, simplifyTolerance);
    }

    /// <summary>
    /// Gets the lines for a specific signal connection with optimized filtering.
    /// </summary>
    public async Task<string[]> GetLinesForSignalConnection(string prevSignalId, string nextSignalId, int maxLines = 5)
    {
        try
        {
            using var scope = _scopeFactory.CreateScope();
            await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

            var signalLine = await context.SignalLines.FindAsync(prevSignalId, nextSignalId);

            if (signalLine != null) return [signalLine.Line.AsText()];

            var routeLines = await GetFilteredRouteLines(
                "WHERE prev_signal = @prevSignalId AND next_signal = @nextSignalId",
                [new("@prevSignalId", prevSignalId), new("@nextSignalId", nextSignalId)],
                maxLines);

            // no recorded route between these signals yet, that's not an error
            if (routeLines.Length == 0) return [];

            var result = MergeByProjectionSort(routeLines);

            return [result.AsText()];
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error getting lines for signal connection {PrevSignalId} -> {NextSignalId}",
                prevSignalId, nextSignalId);
            return [];
        }
    }

    /// <summary>
    ///     The most connections <see cref="GetLinesForSignalConnections" /> accepts in one request.
    /// </summary>
    public const int MaxConnectionsPerRequest = 1000;

    /// <summary>
    /// Gets the lines for many signal connections at once, with the same result per connection as
    /// <see cref="GetLinesForSignalConnection" />: one query for the stored lines and one for the route points of
    /// the rest, instead of a round trip and two queries per connection.
    /// </summary>
    /// <returns>The lines of each connection, in the order of <paramref name="connections" /> (empty if none).</returns>
    public async Task<string[][]> GetLinesForSignalConnections(IReadOnlyList<(string Prev, string Next)> connections,
        int maxLines = 5)
    {
        var linesByConnection = new Dictionary<(string Prev, string Next), string[]>();
        var distinct = connections.Distinct().ToArray();

        if (distinct.Length > 0)
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

                var storedLines = await context.Database
                    .SqlQueryRaw<ConnectionLineRow>(
                        """
                        SELECT s.prev_signal, s.next_signal, ST_AsText(s.line) AS line
                        FROM signal_lines s
                        JOIN unnest(@prevSignals, @nextSignals) AS c(prev_signal, next_signal)
                          ON s.prev_signal = c.prev_signal AND s.next_signal = c.next_signal
                        """,
                        new NpgsqlParameter("@prevSignals", distinct.Select(c => c.Prev).ToArray()),
                        new NpgsqlParameter("@nextSignals", distinct.Select(c => c.Next).ToArray()))
                    .ToArrayAsync();

                // re-format with NTS, so the WKT is exactly what GetLinesForSignalConnection returns
                var wktReader = new WKTReader(NtsGeometryServices.Instance);
                foreach (var row in storedLines)
                    linesByConnection[(row.PrevSignal, row.NextSignal)] = [wktReader.Read(row.Line).AsText()];

                var missing = distinct.Where(c => !linesByConnection.ContainsKey(c)).ToArray();

                if (missing.Length > 0)
                {
                    // same as GetFilteredRouteLines, but for every missing connection at once
                    var routeLines = await context.Database
                        .SqlQueryRaw<ConnectionLineRow>(
                            """
                            WITH wanted AS (
                                SELECT * FROM unnest(@prevSignals, @nextSignals) AS w(prev_signal, next_signal)
                            ),
                            grouped_lines AS (
                                SELECT rp.prev_signal, rp.next_signal,
                                       ST_AsText(ST_MakeLine(rp.point ORDER BY rp.created_at)) AS line,
                                       COUNT(*) AS point_count
                                FROM route_points rp
                                JOIN wanted w ON rp.prev_signal = w.prev_signal AND rp.next_signal = w.next_signal
                                GROUP BY rp.prev_signal, rp.next_signal, rp.train_id, rp.run_id
                                HAVING COUNT(*) > 2
                            ),
                            ranked AS (
                                SELECT prev_signal, next_signal, line,
                                       ROW_NUMBER() OVER (PARTITION BY prev_signal, next_signal ORDER BY point_count DESC) AS rn
                                FROM grouped_lines
                            )
                            SELECT prev_signal, next_signal, line
                            FROM ranked
                            WHERE rn <= @maxLines
                            """,
                            new NpgsqlParameter("@prevSignals", missing.Select(c => c.Prev).ToArray()),
                            new NpgsqlParameter("@nextSignals", missing.Select(c => c.Next).ToArray()),
                            new NpgsqlParameter("@maxLines", maxLines))
                        .ToArrayAsync();

                    foreach (var group in routeLines.GroupBy(r => (r.PrevSignal, r.NextSignal)))
                    {
                        try
                        {
                            linesByConnection[group.Key] = [MergeByProjectionSort(group.Select(r => r.Line)).AsText()];
                        }
                        catch (Exception ex)
                        {
                            _logger.LogWarning(ex, "Failed to merge lines for signal connection {PrevSignalId} -> {NextSignalId}",
                                group.Key.PrevSignal, group.Key.NextSignal);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error getting lines for {Count} signal connections", distinct.Length);
            }
        }

        var result = new string[connections.Count][];
        for (var i = 0; i < connections.Count; i++)
            result[i] = linesByConnection.GetValueOrDefault(connections[i]) ?? [];

        return result;
    }

    private sealed class ConnectionLineRow
    {
        public required string PrevSignal { get; init; }
        public required string NextSignal { get; init; }
        public required string Line { get; init; }
    }

    /// <summary>
    /// Optimized helper method using raw SQL for better performance.
    /// </summary>
    private async Task<string[]> GetFilteredRouteLines(string whereClause, NpgsqlParameter[] parameters, int maxLines)
    {
        using var scope = _scopeFactory.CreateScope();
        await using var context = scope.ServiceProvider.GetRequiredService<SmoContext>();

        var sql = $"""
                   WITH filtered_points AS (
                       SELECT train_id, run_id, point, created_at
                       FROM route_points
                       {whereClause}
                       ORDER BY created_at
                   ),
                   grouped_lines AS (
                       SELECT train_id, run_id, 
                              ST_AsText(ST_MakeLine(point ORDER BY created_at)) as line_wkt,
                              COUNT(*) as point_count
                       FROM filtered_points
                       GROUP BY train_id, run_id
                       HAVING COUNT(*) > 2
                   )
                   SELECT line_wkt
                   FROM grouped_lines
                   ORDER BY point_count DESC
                   LIMIT @maxLines
                   """;

        var allParams = new List<NpgsqlParameter>();
        allParams.AddRange(parameters);
        allParams.Add(new("@maxLines", maxLines));

        var results = await context.Database
            // ReSharper disable once CoVariantArrayConversion
            .SqlQueryRaw<string>(sql, [.. allParams])
            .ToArrayAsync();

        return results;
    }

    [LoggerMessage(LogLevel.Trace, "Received train data for {ServerCount} servers")]
    partial void LogReceivedTrainDataForServers(int serverCount);

    [LoggerMessage(LogLevel.Information, "Updated {Count} route points of {RunCount} runs with new signal data")]
    partial void LogBackfilledRoutePointSignals(int count, int runCount);

    [LoggerMessage(LogLevel.Information, "Updated {Count} signal lines in {ElapsedMilliseconds} ms")]
    partial void LogUpdatedCountSignalLines(int count, long elapsedMilliseconds);
}
