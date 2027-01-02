using System.Net;
using FluentAssertions;
using SMOBackend.Services.ApiClients;

namespace SMOBackend.Tests.Services;

public class SteamApiClientTests
{
    private const string Found = """{"response":{"success":1,"steamid":"76561190000000001"}}""";

    private static HttpRequestException DnsFailure() =>
        new(HttpRequestError.NameResolutionError, "Name or service not known");

    private static SteamApiClient CreateClient(FakeHandler handler) => new("key", handler, TimeSpan.Zero);

    [Fact]
    public async Task Request_SteamUnreachableTwice_SucceedsOnTheThirdTry()
    {
        var handler = new FakeHandler(attempt => attempt < 3 ? throw DnsFailure() : Answer(HttpStatusCode.OK, Found));

        var steamId = await CreateClient(handler).ResolveVanityUrl("someone");

        steamId.Should().Be("76561190000000001");
        handler.Attempts.Should().Be(3);
    }

    [Fact]
    public async Task Request_SteamStaysUnreachable_ThrowsAConnectionError()
    {
        var handler = new FakeHandler(_ => throw DnsFailure());

        var act = () => CreateClient(handler).ResolveVanityUrl("someone");

        var thrown = await act.Should().ThrowAsync<HttpRequestException>();
        SteamApiClient.IsConnectionError(thrown.Which).Should().BeTrue();
        handler.Attempts.Should().Be(3);
    }

    [Fact]
    public async Task Request_RateLimitedOnce_IsTriedAgain()
    {
        var handler = new FakeHandler(attempt =>
            attempt == 1 ? Answer(HttpStatusCode.TooManyRequests) : Answer(HttpStatusCode.OK, Found));

        (await CreateClient(handler).ResolveVanityUrl("someone")).Should().Be("76561190000000001");
        handler.Attempts.Should().Be(2);
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden, 1)]
    [InlineData(HttpStatusCode.TooManyRequests, 3)]
    public async Task Request_SteamAnswersWithAnError_IsNotAConnectionError(HttpStatusCode status, int attempts)
    {
        var handler = new FakeHandler(_ => Answer(status));

        var act = () => CreateClient(handler).ResolveVanityUrl("someone");

        var thrown = await act.Should().ThrowAsync<HttpRequestException>();
        SteamApiClient.IsConnectionError(thrown.Which).Should().BeFalse();
        handler.Attempts.Should().Be(attempts);
    }

    private static HttpResponseMessage Answer(HttpStatusCode status, string body = "") =>
        new(status) { Content = new StringContent(body) };

    private sealed class FakeHandler(Func<int, HttpResponseMessage> answer) : HttpMessageHandler
    {
        public int Attempts { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,
            CancellationToken cancellationToken) => Task.FromResult(answer(++Attempts));
    }
}
