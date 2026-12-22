using System.Net;
using System.Reflection;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Moq;
using SMOBackend.Models;
using SMOBackend.Services;
using SMOBackend.Services.ApiClients;

namespace SMOBackend.Tests.Services;

/// <summary>
///     Tests for how invalid answers of the SimRail time API are handled.
/// </summary>
public class TimeDataServiceTests
{
    private const long ValidTime = 1797932378780;
    private static readonly string[] ServerCodes = ["pl11", "pl1"];

    private static SimrailApiClient CreateClient(Func<string, string> time, string timezone = "1") =>
        new(new Mock<ILogger<SimrailApiClient>>().Object, 0, TimeSpan.Zero, new FakeHandler(uri =>
        {
            var serverCode = uri.Query.Split('=')[1];
            return uri.AbsolutePath.EndsWith("getTimeZone", StringComparison.Ordinal) ? timezone : time(serverCode);
        }));

    [Theory]
    [InlineData("-1")]
    [InlineData("0")]
    [InlineData("null")]
    public async Task GetTime_InvalidTime_Throws(string answer)
    {
        using var client = CreateClient(_ => answer);

        var act = () => client.GetTimeAsync("pl11", CancellationToken.None);

        await act.Should().ThrowAsync<SimrailApiParseException>();
    }

    [Fact]
    public async Task GetTime_ValidTime_IsReturned()
    {
        using var client = CreateClient(_ => ValidTime.ToString());

        var (time, _) = await client.GetTimeAsync("pl11", CancellationToken.None);

        time.Should().Be(ValidTime);
    }

    [Fact]
    public async Task GetTimezone_Negative_IsValid()
    {
        using var client = CreateClient(_ => ValidTime.ToString(), "-3");

        (await client.GetTimezoneAsync("pl2", CancellationToken.None)).Should().Be(-3);
    }

    [Fact]
    public async Task InvalidTimeOfOneServer_KeepsItsLastTime_AndUpdatesTheOthers()
    {
        using var client = CreateClient(code => code == "pl11" ? "-1" : ValidTime.ToString());
        var scopeFactory = new Mock<IServiceScopeFactory>().Object;
        var servers = new ServerDataService(new Mock<ILogger<ServerDataService>>().Object, null!, scopeFactory, null!);
        // ServerDataService's Data is the one BaseTimeAlignedDataService re-declares (new)
        typeof(BaseTimeAlignedDataService<ServerStatus[]>).GetProperty("Data")!.SetValue(servers, ServerCodes
            .Select(code => new ServerStatus { ServerCode = code, ServerName = code, ServerRegion = "EU", IsActive = true })
            .ToArray());

        var sut = new TimeDataService(new Mock<ILogger<TimeDataService>>().Object, scopeFactory, servers, client);
        var last = new TimeData(ValidTime - 300_000, 1, DateTime.UtcNow.AddMinutes(-5));
        typeof(BaseDataService<Dictionary<string, TimeData>>).GetProperty("Data")!
            .SetValue(sut, new Dictionary<string, TimeData> { ["pl11"] = last });

        var result = await (Task<Dictionary<string, TimeData>>)typeof(BaseServerDataService<TimeData>)
            .GetMethod("FetchData", BindingFlags.NonPublic | BindingFlags.Instance)!
            .Invoke(sut, [CancellationToken.None])!;

        result["pl11"].Should().BeSameAs(last);
        result["pl1"].Time.Should().Be(ValidTime);
    }

    private sealed class FakeHandler(Func<Uri, string> answer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,
            CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(answer(request.RequestUri!)),
                Headers = { Date = DateTimeOffset.UtcNow }
            });
    }
}
