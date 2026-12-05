using System.Net;
using System.Text;
using System.Text.Json;
using LacunaAuto.Web.Endpoints;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace LacunaAuto.UI.Shared.Tests;

// Exercises the Web proxy contract that the browser ListingsClient talks to:
// upstream route composition, content passthrough, API 400 passthrough, and 502 fallback.
public sealed class ListingsProxyEndpointTests
{
    [Fact]
    public async Task LocationsRoute_ShouldForwardToTheApiLocationsPathAndPassTheBodyThrough()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""["Kyiv, Ukraine","Lviv, Ukraine"]"""));

        using var response = await fixture.Client.GetAsync("/api/listings/locations", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(["/api/listings/locations"], fixture.Upstream.RequestTargets);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(2, payload.RootElement.GetArrayLength());
        Assert.Equal("Kyiv, Ukraine", payload.RootElement[0].GetString());
    }

    [Fact]
    public async Task LocationsRoute_ShouldNotShadowTheListingIdRoute()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"id":123}"""));

        using var response = await fixture.Client.GetAsync("/api/listings/123", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["/api/listings/123"], fixture.Upstream.RequestTargets);
    }

    [Fact]
    public async Task PageRoute_ShouldForwardLocationTogetherWithEveryExistingParameter()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("&location=")]
    [InlineData("&location=%20%20")]
    public async Task PageRoute_ShouldNotForwardBlankLocation(string querySuffix)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8{querySuffix}",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8", Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Fact]
    public async Task PageRoute_ShouldForwardKeywordTogetherWithEveryExistingParameter()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("&q=")]
    [InlineData("&q=%20%20")]
    public async Task PageRoute_ShouldNotForwardBlankKeyword(string querySuffix)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8{querySuffix}",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8", Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Fact]
    public async Task PageRoute_ShouldKeepLiteralWildcardCharactersEncodedWhenForwardingKeyword()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?page=1&pageSize=8&q=road%5C%25_way%20%20",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?page=1&pageSize=8&q=road%5C%25_way", Assert.Single(fixture.Upstream.RequestTargets));
    }

    // Body type is forwarded raw like the other enum filters, so the API keeps the only validation
    // point and its 400 ProblemDetails reaches the browser unchanged.
    [Fact]
    public async Task PageRoute_ShouldForwardBodyTypeTogetherWithEveryExistingParameter()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("&bodyType=")]
    [InlineData("&bodyType=%20%20")]
    public async Task PageRoute_ShouldNotForwardBlankBodyType(string querySuffix)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8{querySuffix}",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8", Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Fact]
    public async Task PageRoute_ShouldPassApiBadRequestThroughWhenTheApiRejectsTheBodyType()
    {
        await using var fixture = await StartProxyAsync(request =>
        {
            Assert.Equal("/api/listings/page?bodyType=Bowling&page=1&pageSize=8", request);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent(
                    """{"title":"Invalid listings filters.","detail":"Query parameter 'bodyType' is unsupported.","traceId":"api-trace"}""",
                    Encoding.UTF8,
                    "application/problem+json")
            };
        });

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?bodyType=Bowling&page=1&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal("api-trace", payload.RootElement.GetProperty("traceId").GetString());
    }

    [Fact]
    public async Task HomeAndOptionRoutes_ShouldNotForwardBodyTypeBecauseOnlyThePageRouteFiltersIt()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""[]"""));

        using var homeResponse = await fixture.Client.GetAsync("/api/listings?bodyType=SUV", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, homeResponse.StatusCode);
        using var detailsResponse = await fixture.Client.GetAsync("/api/listings/123?bodyType=SUV", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailsResponse.StatusCode);

        Assert.Equal(["/api/listings", "/api/listings/123"], fixture.Upstream.RequestTargets);
    }

    [Fact]
    public async Task HomeAndOptionRoutes_ShouldNotForwardKeywordBecauseOnlyThePageRouteSearches()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""[]"""));

        using var homeResponse = await fixture.Client.GetAsync("/api/listings?q=Auto", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, homeResponse.StatusCode);
        using var modelsResponse = await fixture.Client.GetAsync("/api/listings/models?make=Tesla&q=Auto", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, modelsResponse.StatusCode);
        using var locationsResponse = await fixture.Client.GetAsync("/api/listings/locations?q=Auto", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, locationsResponse.StatusCode);

        Assert.Equal(
            ["/api/listings", "/api/listings/models?make=Tesla", "/api/listings/locations"],
            fixture.Upstream.RequestTargets);
    }

    [Fact]
    public async Task PageRoute_ShouldPassApiBadRequestThroughWhenTheApiRejectsTheCombination()
    {
        await using var fixture = await StartProxyAsync(_ => new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent(
                """{"title":"Invalid listings filters.","detail":"Query parameter 'fuelType' is unsupported.","traceId":"api-trace"}""",
                Encoding.UTF8,
                "application/problem+json")
        });

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?fuelType=Unknown&location=Kyiv%2C%20Ukraine&page=1&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal("api-trace", payload.RootElement.GetProperty("traceId").GetString());
    }

    [Fact]
    public async Task LocationsRoute_ShouldReturnBadGatewayWhenTheApiFails()
    {
        await using var fixture = await StartProxyAsync(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError)
        {
            Content = new StringContent("{}", Encoding.UTF8, "application/json")
        });

        using var response = await fixture.Client.GetAsync("/api/listings/locations", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Listings are temporarily unavailable.", payload.RootElement.GetProperty("title").GetString());
    }

    [Fact]
    public async Task LocationsRoute_ShouldReturnBadGatewayWhenTheApiIsUnavailable()
    {
        await using var fixture = await StartProxyAsync(_ => throw new HttpRequestException("The API is unavailable."));

        using var response = await fixture.Client.GetAsync("/api/listings/locations", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
    }

    // Both mileage directions travel through the paged route next to the existing filters.
    [Theory]
    [InlineData("mileage-asc")]
    [InlineData("mileage-desc")]
    public async Task PageRoute_ShouldForwardMileageSortTogetherWithTheOtherPageFilters(string sort)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&mileageFrom=5000&sort={sort}&page=2&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            $"/api/listings/page?make=Tesla&sort={sort}&page=2&pageSize=8&mileageFrom=5000",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("")]
    [InlineData("%20%20")]
    [InlineData("price-asc")]
    [InlineData("newest")]
    public async Task PageRoute_ShouldNotForwardBlankOrUnsupportedSort(string sort)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?page=1&pageSize=8&sort={sort}",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?page=1&pageSize=8", Assert.Single(fixture.Upstream.RequestTargets));
    }

    // The unpaged Home route keeps its own year-only sort contract: a mileage mode is not a Home
    // sort value and is not forwarded there.
    [Theory]
    [InlineData("mileage-asc")]
    [InlineData("mileage-desc")]
    public async Task HomeRoute_ShouldNotForwardMileageSortBecauseOnlyThePageRouteSortsByMileage(string sort)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""[]"""));

        using var mileageResponse = await fixture.Client.GetAsync(
            $"/api/listings?sort={sort}", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, mileageResponse.StatusCode);
        Assert.Equal("/api/listings", Assert.Single(fixture.Upstream.RequestTargets));

        using var yearResponse = await fixture.Client.GetAsync(
            "/api/listings?make=Tesla&sort=year-desc", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, yearResponse.StatusCode);
        Assert.Equal("/api/listings?make=Tesla&sort=year-desc", fixture.Upstream.RequestTargets[1]);
    }

    private static HttpResponseMessage JsonResponse(string json)
    {
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };
    }

    private static async Task<ProxyFixture> StartProxyAsync(Func<string, HttpResponseMessage> upstreamResponseFactory)
    {
        var upstreamHandler = new UpstreamHandler(upstreamResponseFactory);
        var builder = WebApplication.CreateBuilder([]);
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddHttpClient("ListingsApi", client => client.BaseAddress = new Uri("http://127.0.0.1:5133/"))
            .ConfigurePrimaryHttpMessageHandler(() => upstreamHandler);

        var proxy = builder.Build();
        proxy.MapListingsProxyEndpoints();
        await proxy.StartAsync(TestContext.Current.CancellationToken);

        return new ProxyFixture(proxy, new HttpClient { BaseAddress = new Uri(proxy.Urls.First()) }, upstreamHandler);
    }

    private sealed class UpstreamHandler(Func<string, HttpResponseMessage> upstreamResponseFactory) : HttpMessageHandler
    {
        private readonly Func<string, HttpResponseMessage> _upstreamResponseFactory = upstreamResponseFactory;

        public List<string> RequestTargets { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var target = request.RequestUri!.PathAndQuery;
            RequestTargets.Add(target);
            return Task.FromResult(_upstreamResponseFactory(target));
        }
    }

    private sealed class ProxyFixture(
        WebApplication proxy,
        HttpClient client,
        UpstreamHandler upstream) : IAsyncDisposable
    {
        private readonly WebApplication _proxy = proxy;
        private readonly HttpClient _client = client;

        public HttpClient Client => _client;

        public UpstreamHandler Upstream => upstream;

        public async ValueTask DisposeAsync()
        {
            _client.Dispose();
            await _proxy.StopAsync();
            await _proxy.DisposeAsync();
        }
    }
}
