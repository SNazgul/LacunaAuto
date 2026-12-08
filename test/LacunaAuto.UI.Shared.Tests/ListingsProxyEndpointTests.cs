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

    // Both price directions travel through the paged route next to the currency they compare inside
    // of. The proxy keeps the pairing itself out of the way: it forwards the sort name and the
    // currency as separate parameters and lets the API judge the pairing.
    [Theory]
    [InlineData("price-asc")]
    [InlineData("price-desc")]
    public async Task PageRoute_ShouldForwardPriceSortTogetherWithItsCurrencyAndTheOtherPageFilters(string sort)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&currency=USD&mileageFrom=5000&sort={sort}&page=2&pageSize=8&priceFrom=1000",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            $"/api/listings/page?make=Tesla&sort={sort}&page=2&pageSize=8&mileageFrom=5000&currency=USD&priceFrom=1000",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("")]
    [InlineData("%20%20")]
    [InlineData("price")]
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

    // A price sort that names no currency is still forwarded: the API stays the only validation point,
    // and its 400 ProblemDetails reaches the browser with its title and traceId intact.
    [Fact]
    public async Task PageRoute_ShouldPassApiBadRequestThroughWhenPriceSortHasNoCurrency()
    {
        await using var fixture = await StartProxyAsync(request =>
        {
            Assert.Equal("/api/listings/page?sort=price-asc&page=1&pageSize=8", request);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent(
                    """{"title":"Invalid listings filters.","detail":"Query parameter 'currency' is required when 'sort' requests price ordering.","traceId":"api-trace"}""",
                    Encoding.UTF8,
                    "application/problem+json")
            };
        });

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?sort=price-asc&page=1&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            "Query parameter 'currency' is required when 'sort' requests price ordering.",
            payload.RootElement.GetProperty("detail").GetString());
        Assert.Equal("api-trace", payload.RootElement.GetProperty("traceId").GetString());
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

    // A price mode is a page-route value too. The Home route has no currency filter at all, so the
    // proxy never forwards one there and never turns a Home request into a price ordering.
    [Theory]
    [InlineData("price-asc")]
    [InlineData("price-desc")]
    public async Task HomeRoute_ShouldNotForwardPriceSortBecauseOnlyThePageRouteSortsByPrice(string sort)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""[]"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings?sort={sort}&currency=USD", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["/api/listings"], fixture.Upstream.RequestTargets);
    }

    // Currency options come from their own published-only route; the proxy forwards the path and
    // passes the API body through untouched.
    [Fact]
    public async Task CurrenciesRoute_ShouldForwardToTheApiCurrenciesPathAndPassTheBodyThrough()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""["EUR","UAH","USD"]"""));

        using var response = await fixture.Client.GetAsync("/api/listings/currencies", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(["/api/listings/currencies"], fixture.Upstream.RequestTargets);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(3, payload.RootElement.GetArrayLength());
        Assert.Equal("UAH", payload.RootElement[1].GetString());
    }

    [Fact]
    public async Task CurrenciesRoute_ShouldReturnBadGatewayWhenTheApiFails()
    {
        await using var fixture = await StartProxyAsync(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError)
        {
            Content = new StringContent("{}", Encoding.UTF8, "application/json")
        });

        using var response = await fixture.Client.GetAsync("/api/listings/currencies", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Listings are temporarily unavailable.", payload.RootElement.GetProperty("title").GetString());
    }

    [Fact]
    public async Task CurrenciesRoute_ShouldNotForwardFilterParametersBecauseTheOptionsAreUnfiltered()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""["EUR","USD"]"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/currencies?make=Tesla&currency=EUR&priceFrom=1000&bodyType=SUV",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["/api/listings/currencies"], fixture.Upstream.RequestTargets);
    }

    // The proxy keeps currency and price raw: it trims and encodes, but the API stays the only
    // validation point so its 400 ProblemDetails reaches the browser unchanged.
    [Fact]
    public async Task PageRoute_ShouldForwardCurrencyAndPriceBoundsTogetherWithEveryExistingParameter()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group&currency=UAH&priceFrom=1000000&priceTo=1520000.50",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "/api/listings/page?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc" +
                "&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=8&mileageFrom=10000&mileageTo=15000" +
                "&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group&currency=UAH&priceFrom=1000000&priceTo=1520000.50",
            Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Theory]
    [InlineData("&currency=")]
    [InlineData("&currency=%20%20")]
    [InlineData("&priceFrom=")]
    [InlineData("&priceTo=%20")]
    [InlineData("&currency=&priceFrom=&priceTo=%20")]
    public async Task PageRoute_ShouldNotForwardBlankCurrencyOrPriceBounds(string querySuffix)
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}"""));

        using var response = await fixture.Client.GetAsync(
            $"/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8{querySuffix}",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("/api/listings/page?make=Tesla&sort=year-desc&page=1&pageSize=8", Assert.Single(fixture.Upstream.RequestTargets));
    }

    [Fact]
    public async Task PageRoute_ShouldPassApiBadRequestThroughWhenTheApiRejectsPriceBounds()
    {
        await using var fixture = await StartProxyAsync(request =>
        {
            Assert.Equal("/api/listings/page?page=1&pageSize=8&currency=USD&priceFrom=10000000000", request);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent(
                    """{"title":"Invalid price range parameters.","detail":"Query parameter 'priceFrom' must be less than or equal to 9999999999.99.","traceId":"api-trace"}""",
                    Encoding.UTF8,
                    "application/problem+json")
            };
        });

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=10000000000&page=1&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Invalid price range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal("api-trace", payload.RootElement.GetProperty("traceId").GetString());
    }

    [Fact]
    public async Task PageRoute_ShouldPassApiBadRequestThroughWhenPriceBoundsHaveNoCurrency()
    {
        await using var fixture = await StartProxyAsync(_ => new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent(
                """{"title":"Invalid listings filters.","detail":"Query parameter 'currency' is required when 'priceFrom' or 'priceTo' is provided.","traceId":"api-trace"}""",
                Encoding.UTF8,
                "application/problem+json")
        });

        using var response = await fixture.Client.GetAsync(
            "/api/listings/page?priceFrom=1000&page=1&pageSize=8",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal("api-trace", payload.RootElement.GetProperty("traceId").GetString());
    }

    [Fact]
    public async Task HomeAndOptionRoutes_ShouldNotForwardCurrencyOrPriceBoundsBecauseOnlyThePageRouteFiltersThem()
    {
        await using var fixture = await StartProxyAsync(_ => JsonResponse("""[]"""));

        using var homeResponse = await fixture.Client.GetAsync("/api/listings?currency=EUR&priceFrom=1000", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, homeResponse.StatusCode);
        using var modelsResponse = await fixture.Client.GetAsync("/api/listings/models?make=Tesla&priceTo=1000", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, modelsResponse.StatusCode);
        using var locationsResponse = await fixture.Client.GetAsync("/api/listings/locations?currency=EUR", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, locationsResponse.StatusCode);
        using var detailsResponse = await fixture.Client.GetAsync("/api/listings/123?currency=EUR", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailsResponse.StatusCode);

        Assert.Equal(
            ["/api/listings", "/api/listings/models?make=Tesla", "/api/listings/locations", "/api/listings/123"],
            fixture.Upstream.RequestTargets);
    }

    // The details route is the gallery's data source, so the proxy must hand the browser exactly the
    // order the API produced rather than re-sorting or trimming it. The upstream answer below is
    // deliberately not in position order on the way in: what reaches the client has to be what the
    // API sent.
    [Fact]
    public async Task DetailsRoute_ShouldPassTheOrderedImagesThroughInTheOrderTheApiSentThem()
    {
        await using var fixture = await StartProxyAsync(request =>
        {
            Assert.Equal("/api/listings/123", request);
            return JsonResponse("""
                {"id":123,"make":"Tesla","model":"Model 3","imageUrl":"https://cdn.example/cover.jpg",
                 "images":[{"position":2,"url":"https://cdn.example/second.jpg"},
                           {"position":3,"url":"https://cdn.example/third.jpg"},
                           {"position":1,"url":"https://cdn.example/cover.jpg"}]}
                """);
        });

        using var response = await fixture.Client.GetAsync("/api/listings/123", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["/api/listings/123"], fixture.Upstream.RequestTargets);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal("https://cdn.example/cover.jpg", payload.RootElement.GetProperty("imageUrl").GetString());
        var images = payload.RootElement.GetProperty("images").EnumerateArray().ToList();
        Assert.Equal(3, images.Count);
        Assert.Equal([2, 3, 1], images.Select(image => image.GetProperty("position").GetInt32()));
        Assert.Equal(
            ["https://cdn.example/second.jpg", "https://cdn.example/third.jpg", "https://cdn.example/cover.jpg"],
            images.Select(image => image.GetProperty("url").GetString()));
    }

    // A listing the API does not publish answers 404 with a body. Without a body the Web host would
    // re-execute its HTML not-found page and the client would read HTML where it expects a status.
    [Fact]
    public async Task DetailsRoute_ShouldReturnAJsonNotFoundRatherThanTheHtmlNotFoundPage()
    {
        await using var fixture = await StartProxyAsync(request =>
        {
            Assert.Equal("/api/listings/9017", request);
            return new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("""{"title":"Not found."}""", Encoding.UTF8, "application/problem+json")
            };
        });

        using var response = await fixture.Client.GetAsync("/api/listings/9017", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        Assert.Equal(404, payload.RootElement.GetProperty("status").GetInt32());
        Assert.Equal("Listing not found", payload.RootElement.GetProperty("title").GetString());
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
