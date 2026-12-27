using Newtonsoft.Json;
using SMOBackend.Models;

namespace SMOBackend.Services;

/// <summary>
///     Remembers since when each player has been dispatching at a station. The game's API only tells who is at a
///     station now, so the start is the time the player was first seen there.
/// </summary>
/// <param name="filePath">
///     Where the sessions are kept over a restart of this service, or null to keep them in memory only.
/// </param>
public class DispatcherSessionTracker(string? filePath = null)
{
    /// <summary>
    ///     A player missing from a station for at most this long is still in the same session (a hiccup of the API).
    /// </summary>
    internal static readonly TimeSpan Grace = TimeSpan.FromSeconds(30);

    /// <summary>
    ///     Saved sessions older than this are not loaded: too much can have happened in the meantime.
    /// </summary>
    internal static readonly TimeSpan MaxFileAge = TimeSpan.FromMinutes(10);

    private static readonly TimeSpan SaveInterval = TimeSpan.FromSeconds(30);

    private readonly Lock _lock = new();
    private readonly HashSet<string> _seenServers = [];
    private readonly Dictionary<SessionKey, Session> _sessions = [];

    private DateTime _lastSave = DateTime.MinValue;

    /// <summary>
    ///     Whether the sessions of before the start are known, so a player who is first seen later than those
    ///     started at most a short downtime ago.
    /// </summary>
    private bool _loaded;

    /// <summary>
    ///     Loads the sessions saved before the last stop, if they are recent enough.
    /// </summary>
    /// <returns>Whether sessions were loaded.</returns>
    public bool Load(DateTime nowUtc)
    {
        if (filePath == null || !File.Exists(filePath)) return false;

        var saved = JsonConvert.DeserializeObject<SavedSessions>(File.ReadAllText(filePath));
        if (saved == null || nowUtc - saved.SavedAt > MaxFileAge) return false;

        lock (_lock)
        {
            foreach (var session in saved.Sessions)
            {
                _sessions[new(session.ServerCode, session.StationId, session.Player)] =
                    new(session.Since, session.LastSeen);
            }

            _loaded = true;
        }

        return true;
    }

    /// <summary>
    ///     Sets <see cref="StationDispatcher.Since" /> of every dispatcher in a server's freshly fetched stations.
    ///     It stays null for a player who was already there when this service first saw the server and whose
    ///     session isn't known from before.
    /// </summary>
    public void Apply(string serverCode, Station[] stations, DateTime nowUtc)
    {
        lock (_lock)
        {
            var firstFetch = _seenServers.Add(serverCode);

            foreach (var station in stations)
            {
                foreach (var dispatcher in station.DispatchedBy ?? [])
                {
                    var key = new SessionKey(serverCode, station.Id, PlayerKey(dispatcher));

                    if (_sessions.TryGetValue(key, out var session))
                    {
                        session.LastSeen = nowUtc;
                    }
                    else
                    {
                        // already there at the first look: the start is only known when the sessions of before
                        // were loaded (then the player arrived during the short downtime)
                        session = new(firstFetch && !_loaded ? null : nowUtc, nowUtc);
                        _sessions[key] = session;
                    }

                    dispatcher.Since = session.Since;
                }
            }

            foreach (var key in _sessions
                         .Where(s => s.Key.ServerCode == serverCode && nowUtc - s.Value.LastSeen > Grace)
                         .Select(s => s.Key)
                         .ToArray())
                _sessions.Remove(key);
        }

        // also when nothing changed: the file's time tells how long the service was down
        bool saveDue;
        lock (_lock) saveDue = nowUtc - _lastSave >= SaveInterval;
        if (saveDue) Save(nowUtc);
    }

    /// <summary>
    ///     Writes the sessions to the file, if there is one.
    /// </summary>
    public void Save(DateTime nowUtc)
    {
        if (filePath == null) return;

        lock (_lock)
        {
            var saved = new SavedSessions(nowUtc,
            [
                .. _sessions.Select(s => new SavedSession(s.Key.ServerCode, s.Key.StationId, s.Key.Player,
                    s.Value.Since, s.Value.LastSeen)),
            ]);
            _lastSave = nowUtc;

            Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
            var tempFilePath = filePath + ".tmp";
            File.WriteAllText(tempFilePath, JsonConvert.SerializeObject(saved));
            File.Move(tempFilePath, filePath, true);
        }
    }

    // SteamId is the text "null" for an Xbox player
    private static string PlayerKey(StationDispatcher dispatcher) =>
        dispatcher.XboxId is { } xboxId && dispatcher.SteamId is "null" or "" ? $"xbox:{xboxId}" : dispatcher.SteamId;

    private readonly record struct SessionKey(string ServerCode, string StationId, string Player);

    private sealed class Session(DateTime? since, DateTime lastSeen)
    {
        public DateTime? Since { get; } = since;
        public DateTime LastSeen { get; set; } = lastSeen;
    }

    private sealed record SavedSession(
        string ServerCode,
        string StationId,
        string Player,
        DateTime? Since,
        DateTime LastSeen);

    private sealed record SavedSessions(DateTime SavedAt, SavedSession[] Sessions);
}
