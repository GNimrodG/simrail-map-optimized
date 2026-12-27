using FluentAssertions;
using SMOBackend.Models;
using SMOBackend.Services;

namespace SMOBackend.Tests.Services;

public class DispatcherSessionTrackerTests
{
    private static readonly DateTime Start = new(2026, 12, 27, 12, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Apply_PlayerAlreadyThereAtTheFirstLook_HasNoStart()
    {
        var sut = new DispatcherSessionTracker();

        Apply(sut, Start, "a").Should().BeNull();
        Apply(sut, Start.AddMinutes(5), "a").Should().BeNull();
    }

    [Fact]
    public void Apply_PlayerArrivingLater_KeepsTheTimeOfArrival()
    {
        var sut = new DispatcherSessionTracker();
        Apply(sut, Start, null);

        Apply(sut, Start.AddMinutes(1), "a").Should().Be(Start.AddMinutes(1));
        Apply(sut, Start.AddHours(2), "a").Should().Be(Start.AddMinutes(1));
    }

    [Fact]
    public void Apply_PlayerMissingForAMoment_StaysInTheSameSession()
    {
        var sut = new DispatcherSessionTracker();
        Apply(sut, Start, null);
        Apply(sut, Start.AddMinutes(1), "a");

        Apply(sut, Start.AddMinutes(1).AddSeconds(10), null);
        Apply(sut, Start.AddMinutes(1).AddSeconds(20), "a").Should().Be(Start.AddMinutes(1));
    }

    [Fact]
    public void Apply_PlayerComingBackLater_StartsANewSession()
    {
        var sut = new DispatcherSessionTracker();
        Apply(sut, Start, null);
        Apply(sut, Start.AddMinutes(1), "a");

        Apply(sut, Start.AddMinutes(2), null);
        Apply(sut, Start.AddMinutes(3), null);
        Apply(sut, Start.AddMinutes(4), "a").Should().Be(Start.AddMinutes(4));
    }

    [Fact]
    public void Apply_AnotherPlayerTakingOver_StartsTheirOwnSession()
    {
        var sut = new DispatcherSessionTracker();
        Apply(sut, Start, null);
        Apply(sut, Start.AddMinutes(1), "a");

        Apply(sut, Start.AddMinutes(30), "b").Should().Be(Start.AddMinutes(30));
    }

    [Fact]
    public void Load_SessionsOfBeforeARestart_AreContinued()
    {
        var file = Path.Combine(Path.GetTempPath(), $"dispatcher-sessions-{Guid.NewGuid():N}.json");
        try
        {
            var before = new DispatcherSessionTracker(file);
            Apply(before, Start, null);
            Apply(before, Start.AddMinutes(1), "a");
            before.Save(Start.AddMinutes(20));

            var after = new DispatcherSessionTracker(file);
            after.Load(Start.AddMinutes(22)).Should().BeTrue();

            Apply(after, Start.AddMinutes(22), "a").Should().Be(Start.AddMinutes(1));
            // arrived while the service was down
            Apply(after, Start.AddMinutes(22), "b", "other station").Should().Be(Start.AddMinutes(22));
        }
        finally
        {
            File.Delete(file);
        }
    }

    [Fact]
    public void Load_OldFile_IsIgnored()
    {
        var file = Path.Combine(Path.GetTempPath(), $"dispatcher-sessions-{Guid.NewGuid():N}.json");
        try
        {
            var before = new DispatcherSessionTracker(file);
            Apply(before, Start, null);
            Apply(before, Start.AddMinutes(1), "a");
            before.Save(Start.AddMinutes(2));

            var after = new DispatcherSessionTracker(file);
            after.Load(Start.AddHours(3)).Should().BeFalse();

            Apply(after, Start.AddHours(3), "a").Should().BeNull();
        }
        finally
        {
            File.Delete(file);
        }
    }

    /// <summary>
    ///     One fetch of a server with a single station, dispatched by the given player (or nobody).
    /// </summary>
    /// <returns>The start of the player's session.</returns>
    private static DateTime? Apply(DispatcherSessionTracker sut, DateTime nowUtc, string? steamId,
        string stationId = "station")
    {
        var station = new Station
        {
            Id = stationId,
            Name = stationId,
            Prefix = "ST",
            DifficultyLevel = 1,
            Latitude = 0,
            Longitude = 0,
            MainImageUrl = null,
            AdditionalImage1Url = null,
            AdditionalImage2Url = null,
            DispatchedBy = steamId == null ? [] : [new() { ServerCode = "en1", SteamId = steamId, XboxId = null }],
        };

        sut.Apply("en1", [station], nowUtc);

        return station.DispatchedBy.FirstOrDefault()?.Since;
    }
}
