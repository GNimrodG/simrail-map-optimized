using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;
using MessagePack.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.OpenApi;
using Newtonsoft.Json;
using Prometheus;
using Prometheus.SystemMetrics;
using Scalar.AspNetCore;
using SMOBackend.Analytics;
using SMOBackend.Analytics.Schedule;
using SMOBackend.Data;
using SMOBackend.HealthChecks;
using SMOBackend.Hubs;
using SMOBackend.Services;
using SMOBackend.Services.ApiClients;
using SMOBackend.Utils;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddCors(options =>
{
    options.AddPolicy(
        "AllowLocalAndProduction",
        policyBuilder =>
            policyBuilder
                .AllowAnyHeader()
                .AllowAnyMethod()
                .AllowCredentials()
                .WithOrigins(
                    "http://localhost:5173",
                    "http://localhost:4173",
                    "http://localhost:8095", // the railway map's signal paths view (simrail-railmap tools/signal-paths)
                    StdUtils.GetEnvVar("FRONTEND_URL", "https://smo.data-unknown.com")
                )
                .SetPreflightMaxAge(TimeSpan.FromHours(2))
    ); // Maximum value most browsers support
});

// Only the actions with [HttpCacheExpiration]/[HttpCacheValidation] get cache headers: everything else is live data
// (and SignalR responses must not be buffered for ETags)
// Gzip/Brotli for the JSON responses, so they're compressed even when no reverse proxy in front does it; the batched
// station timetables are ~1 MB uncompressed.
// HTTPS is fine here: the responses hold no secrets for BREACH to extract.
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
    options.Providers.Add<BrotliCompressionProvider>();
    options.Providers.Add<GzipCompressionProvider>();
});
// Optimal instead of the default Fastest: Fastest Brotli came out bigger than gzip (79 vs 51 KB for 5 stations), and
// browsers pick br when both are offered
builder.Services.Configure<BrotliCompressionProviderOptions>(o => o.Level = CompressionLevel.Optimal);
builder.Services.Configure<GzipCompressionProviderOptions>(o => o.Level = CompressionLevel.Optimal);

builder.Services.AddHttpCacheHeaders(middlewareOptionsAction: options => options.DisableGlobalHeaderGeneration = true);

builder.Services.AddControllers()
    .AddNewtonsoftJson(options =>
    {
        options.SerializerSettings.ReferenceLoopHandling = ReferenceLoopHandling.Ignore;
        options.SerializerSettings.NullValueHandling = NullValueHandling.Ignore;
        options.SerializerSettings.Converters.Add(new PointJsonConverter());
    });

// Learn more about configuring OpenAPI at https://aka.ms/aspnet/openapi
builder.Services.AddOpenApi(options =>
{
    options.AddDocumentTransformer((doc, _, _) =>
        {
            doc.Info.Title = "SMO Backend API";
            doc.Info.Version = "v1";
            doc.Info.Description = "API for the SMO backend";
            doc.Info.Contact = new()
            {
                Name = "Nimród \"GNimrodG\" Glöckl",
                Email = "g.nimrod.g@data-unknown.com",
                Url = new("https://github.com/GNimrodG/"),
            };
            doc.Info.License = new()
            {
                Name = "AGPL-3.0",
                Url = new("https://github.com/GNimrodG/simrail-map-optimized/blob/master/LICENSE"),
            };

            if (StdUtils.GetEnvVar("ASPNETCORE_ENVIRONMENT", "") != "Development")
            {
                doc.Servers?.Clear();
            }

            doc.Servers?.Add(
                new()
                {
                    Url = "https://api.smo.data-unknown.com",
                    Description = "Production server",
                }
            );

            // Add Monitoring tag to the document
            doc.Tags ??= new HashSet<OpenApiTag>();
            var monitoringTag = new OpenApiTag { Name = "Monitoring", Description = "Health and metrics endpoints" };
            doc.Tags.Add(monitoringTag);

            // Add metrics endpoint to OpenAPI documentation
            var metricsPath = new OpenApiPathItem();
            metricsPath.AddOperation(HttpMethod.Get, new()
            {
                Tags = new HashSet<OpenApiTagReference> { new("Monitoring", doc) },
                Summary = "Get Prometheus metrics",
                Description = "Returns all Prometheus metrics in text format",
                Responses = new()
                {
                    ["200"] = new OpenApiResponse
                    {
                        Description = "Prometheus metrics in text format",
                        Content = new Dictionary<string, IOpenApiMediaType>
                        {
                            ["text/plain"] = new OpenApiMediaType
                            {
                                Schema = new OpenApiSchema
                                {
                                    Type = JsonSchemaType.String,
                                    Examples =
                                    [
                                        "# HELP smo_train_count Number of trains\n# TYPE smo_train_count gauge\nsmo_train_count{server=\"int1\"} 0\n"
                                    ]
                                }
                            }
                        }
                    }
                }
            });
            doc.Paths["/metrics"] = metricsPath;

            // Add health check endpoint to OpenAPI documentation
            var healthPath = new OpenApiPathItem();
            healthPath.AddOperation(HttpMethod.Get, new()
            {
                Tags = new HashSet<OpenApiTagReference> { new("Monitoring", doc) },
                Summary = "Get health check",
                Description = "Returns the health status of the application",
                Responses = new()
                {
                    ["200"] = new OpenApiResponse
                    {
                        Description = "Health check response",
                        Content = new Dictionary<string, IOpenApiMediaType>
                        {
                            ["text/plain"] = new OpenApiMediaType
                            {
                                Schema = new OpenApiSchema
                                {
                                    Type = JsonSchemaType.String,
                                    Examples = ["Healthy"]
                                }
                            }
                        }
                    }
                }
            });
            doc.Paths["/health"] = healthPath;

            return Task.CompletedTask;
        }
    );
}).AddSwaggerGenNewtonsoftSupport();

builder.Services.AddSignalR(options =>
    {
        // MessagePack only: the JSON protocol can't serialize the hub's geometry (NetTopologySuite) values,
        // JSON clients would be dropped on the first signal update instead of being refused at the handshake
        options.SupportedProtocols = ["messagepack"];
    })
    .AddMessagePackProtocol();

builder.Services.AddLogging(loggingBuilder =>
{
    loggingBuilder.AddSimpleConsole(options =>
    {
        options.IncludeScopes = true;
        options.SingleLine = true;
        options.TimestampFormat = "[HH:mm:ss] ";
    });
});

var envConn = StdUtils.GetEnvVar("DATABASE_URL", "");
var connectionString = string.IsNullOrWhiteSpace(envConn)
    ? builder.Configuration.GetConnectionString("DefaultConnection")
    : envConn;

if (string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException(
        "No connection string provided. Set DATABASE_URL or DefaultConnection."
    );

// Limit DbContext pool size for smaller memory footprint
var dbContextPoolSize = StdUtils.GetEnvVar("DB_CONTEXT_POOL_SIZE", 32);
if (dbContextPoolSize <= 0) dbContextPoolSize = 32;

// Configure a small EF memory cache (note: size units require entry sizes to be set to be enforced)
var efCacheSizeMb = StdUtils.GetEnvVar("EF_MEMORY_CACHE_SIZE_MB", 64);
if (efCacheSizeMb <= 0) efCacheSizeMb = 64;
var efCache = new MemoryCache(new MemoryCacheOptions
{
    SizeLimit = efCacheSizeMb * 1024L * 1024L
});

builder.Services.AddDbContextPool<SmoContext>(options =>
        options
            .UseNpgsql(
                connectionString,
                o => o.UseNetTopologySuite().ConfigureDataSource(dso => dso.Name = "smo-backend")
                    // rides out a short database restart (e.g. a database update): transient errors such as
                    // 57P01 or "connection refused" are retried instead of failing
                    .EnableRetryOnFailure(maxRetryCount: 6, maxRetryDelay: TimeSpan.FromSeconds(10),
                        errorCodesToAdd: null)
            )
            .EnableSensitiveDataLogging(builder.Environment.IsDevelopment())
            // a failed attempt is retried (above), so it's a warning, not an error (Sentry reports errors); a call that
            // still fails after the retries throws to its caller, which reports it
            .ConfigureWarnings(w => w.Log(
                (RelationalEventId.CommandError, LogLevel.Warning), (RelationalEventId.ConnectionError, LogLevel.Warning)))
            .UseMemoryCache(efCache)
            .UseSnakeCaseNamingConvention()
    , dbContextPoolSize);

builder.Services.AddSingleton<SimrailApiClient>();
builder.Services.AddSingleton<OsmApiClient>();

var steamApiKey = StdUtils.GetEnvVar("STEAM_API_KEY", "");

builder.Services.AddSingleton(new SteamApiClient(steamApiKey));

var xblIoApiKey = StdUtils.GetEnvVar("XBLIO_API_KEY", "");

builder.Services.AddSingleton(new XblIoApiClient(xblIoApiKey));

// Data services (fetch the data from SimRail)
builder.Services.AddSingletonHostedService<ServerDataService>();
builder.Services.AddSingletonHostedService<TrainDataService>();
builder.Services.AddSingletonHostedService<TrainPositionDataService>();
builder.Services.AddSingletonHostedService<StationDataService>();
builder.Services.AddSingletonHostedService<TimeDataService>();
builder.Services.AddSingletonHostedService<TimetableDataService>();
builder.Services.AddSingletonHostedService<EdrDataService>();
builder.Services.AddSingletonHostedService<TrainTypeService>();

// Analytic services (background processing)
builder.Services.AddSingletonHostedService<SignalAnalyzerService>();
builder.Services.AddSingletonHostedService<ScheduleTrackingService>();
builder.Services.AddSingletonHostedService<TrainDelayAnalyzerService>();
builder.Services.AddSingletonHostedService<TimetableAnalyzerService>();
builder.Services.AddSingletonHostedService<RoutePointAnalyzerService>();
builder.Services.AddSingletonHostedService<ServerRestartAnalyzerService>();
builder.Services.AddSingletonHostedService<StationAnalyzerService>();
builder.Services.AddSingletonHostedService<SpawnAnalyzerService>();

// Client services
builder.Services.AddSingleton<ClientManagerService>();
builder.Services.AddSingletonHostedService<ClientDataSenderService>();

builder.Services.UseHttpClientMetrics();
builder.Services.AddSystemMetrics(false);

builder
    .Services.AddHealthChecks()
    .AddCheck<DatabaseHealthCheck>("Database")
    .AddCheck<DataServiceHealthCheck>("Data Services")
    .ForwardToPrometheus();

// The DSN comes from the image (CI bakes the repo variable SENTRY_BACKEND_DSN in as Sentry__Dsn) or the environment;
// builds without it (local, forks) run with Sentry disabled. The release is the build-time version (AppVersion).
builder.WebHost.UseSentry(options => options.Release = AppVersion.SentryRelease);

var app = builder.Build();

app.Logger.LogInformation("SMO backend version {Version}", AppVersion.Current);

if (string.IsNullOrWhiteSpace(app.Configuration["Sentry:Dsn"]) &&
    string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SENTRY_DSN")))
{
    app.Logger.LogWarning("Sentry DSN is not set (Sentry:Dsn / Sentry__Dsn), error reporting is disabled.");
}

// A client that leaves (closed tab, reload) cancels its request and the work done for it. That isn't an error of the
// backend, so it's answered with 499 (nginx's "client closed request") instead of reaching Sentry as an unhandled
// exception. This runs inside Sentry's middleware, which UseSentry puts first in the pipeline.
app.Use(async (context, next) =>
{
    try
    {
        await next(context);
    }
    catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
    {
        if (!context.Response.HasStarted) context.Response.StatusCode = 499;
    }
});

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.UseDeveloperExceptionPage();
}

app.MapOpenApi();
app.UseSwaggerUI(options =>
{
    options.DocumentTitle = "SMO Backend API";
    options.SwaggerEndpoint("/openapi/v1.json", "SMO Backend API v1");
});
app.MapScalarApiReference(options =>
{
    options.Title = "SMO Backend API";
    options.DarkMode = true;
    options.Theme = ScalarTheme.DeepSpace;
    options.DotNetFlag = true;
});

app.UseResponseCompression();

app.UseHttpsRedirection();

app.UseCors("AllowLocalAndProduction");

app.UseHttpCacheHeaders();

app.Map("/", () => Results.Redirect("/scalar/v1"));
// the build-time version as plain text, like the frontend's /version.txt
app.MapGet("/version", () => Results.Text(AppVersion.Current));
app.MapControllers();
app.MapHub<MainHub>("/signalr");
app.MapHealthChecks("/health");
app.MapMetrics();

// plain HTTP inside the container: TLS ends at the reverse proxy
await app.RunAsync("http://0.0.0.0:3000");
