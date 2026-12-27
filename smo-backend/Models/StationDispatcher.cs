using Newtonsoft.Json;
using SMOBackend.Utils;

namespace SMOBackend.Models;

public class StationDispatcher
{
    [JsonProperty(nameof(ServerCode))]
    [JsonConverter(typeof(InterningStringConverter))]
    public required string ServerCode { get; set; }

    [JsonProperty(nameof(SteamId))] public required string SteamId { get; set; }
    
    [JsonProperty(nameof(XboxId))] public required ulong? XboxId { get; set; }

    /// <summary>
    ///     Since when (UTC) the player has been at the station: not from the game's API, it's the time the player was
    ///     first seen there. Null when the player was already there at the first look.
    /// </summary>
    [JsonProperty(nameof(Since))] public DateTime? Since { get; set; }
}