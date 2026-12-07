using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using LacunaAuto.UI.Shared.Models;
using LacunaAuto.Web.Client.Services;

namespace LacunaAuto.UI.Shared.Tests;

// Preserves the client-contract coverage from feature/listings-ui-api-2-1b,
// adapted to the dedicated details endpoint and JsonException error contract.
public sealed class ListingsClientTests
{
    private const string _cardJson = """
        {
          "id": 8, "make": "Tesla", "model": "Model 3", "trimOrVariant": "Long Range",
          "year": 2023, "price": 45000, "originalCurrencyCode": "USD", "mileage": 12000,
          "fuelType": "Electric", "transmission": "Automatic", "bodyType": "Sedan", "location": "Kyiv, Ukraine",
          "imageUrl": "/images/vehicles/tesla-model-3.svg", "isNew": true
        }
        """;

    [Fact]
    public async Task GetListings_ShouldPreserveAllPublicCardValues()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);
        var listing = Assert.Single(await service.GetListingsAsync(TestContext.Current.CancellationToken));

        Assert.Equal(8, listing.Id);
        Assert.Equal("Tesla", listing.Make);
        Assert.Equal("Model 3", listing.Model);
        Assert.Equal("Long Range", listing.TrimOrVariant);
        Assert.Equal(2023, listing.Year);
        Assert.Equal(45000m, listing.Price);
        Assert.Equal("USD", listing.OriginalCurrencyCode);
        Assert.Equal(12000, listing.Mileage);
        Assert.Equal(FuelType.Electric, listing.FuelType);
        Assert.Equal(TransmissionType.Automatic, listing.Transmission);
        Assert.Equal(BodyType.Sedan, listing.BodyType);
        Assert.Equal("Kyiv, Ukraine", listing.Location);
        Assert.Equal("/images/vehicles/tesla-model-3.svg", listing.ImageUrl);
        Assert.True(listing.IsNew);
    }

    [Fact]
    public async Task GetListings_ShouldAppendEncodedMakeQueryWhenProvided()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group", request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync("Auto%_ Group", TestContext.Current.CancellationToken));
        Assert.Equal("Tesla", listing.Make);
    }

    [Fact]
    public async Task GetListings_ShouldAppendSortQueryWhenSupported()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal("?sort=year-desc", request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync(null, "year-desc", TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Fact]
    public async Task GetListings_ShouldAppendMakeAndSortQueriesWhenBothProvided()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group&sort=year-asc", request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync("Auto%_ Group", "year-asc", TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("newest")]
    public async Task GetListings_ShouldOmitSortQueryWhenValueIsBlankOrUnsupported(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync(null, sort, TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListings_ShouldOmitMakeQueryWhenValueIsBlank(string make)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync(make, TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Fact]
    public async Task GetListingsPage_ShouldAppendPagingMakeModelAndSortQueries()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group&model=Model%25_%203&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 9,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Auto%_ Group", "Model%_ 3", "year-desc", null, null, null, null, 2, 8, null, null, TestContext.Current.CancellationToken);
        Assert.Equal(2, page.Page);
        Assert.Equal(8, page.PageSize);
        Assert.Equal(9, page.TotalCount);
        Assert.Equal(2, page.TotalPages);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    // The two mileage directions belong to the paged route, and the client sends them exactly as
    // the API and the Web proxy name them.
    [Theory]
    [InlineData("mileage-asc")]
    [InlineData("mileage-desc")]
    public async Task GetListingsPage_ShouldAppendMileageSortQueryForBothDirections(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal($"?make=Auto%25_%20Group&sort={sort}&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 9,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Auto%_ Group", null, sort, null, null, null, null, 2, 8, null, null,
            TestContext.Current.CancellationToken);
        Assert.Equal(2, page.Page);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    // The two price directions belong to the paged route as well, and the client sends them exactly as
    // the API and the Web proxy name them, next to the currency the ordering compares inside of.
    [Theory]
    [InlineData("price-asc")]
    [InlineData("price-desc")]
    public async Task GetListingsPage_ShouldAppendPriceSortQueryNextToItsCurrency(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal($"?sort={sort}&page=2&pageSize=8&currency=UAH&priceFrom=1000000", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 9,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync(
            null, null, sort, null, null, null, null, 2, 8, null, null, null, null, null, "UAH", 1000000m, null,
            TestContext.Current.CancellationToken);
        Assert.Equal(2, page.Page);
        Assert.Equal(9, page.TotalCount);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    // The client is not a second gate for the currency rule: a price ordering travels under its own
    // name exactly like a price amount does, so a request that names no currency is answered by the
    // API's own 400 ProblemDetails instead of being quietly reordered in the browser.
    [Theory]
    [InlineData("price-asc")]
    [InlineData("price-desc")]
    public async Task GetListingsPage_ShouldForwardPriceSortWithoutACurrencySoTheApiCanRejectIt(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal($"?sort={sort}&page=1&pageSize=8", request.RequestUri.Query);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent(
                    """{"title":"Invalid listings filters.","detail":"Query parameter 'currency' is required when 'sort' requests price ordering.","traceId":"trace"}""",
                    Encoding.UTF8,
                    "application/problem+json")
            };
        });

        var exception = await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingsPageAsync(
                null, null, sort, null, null, null, null, 1, 8, null, null, null, null, null, null, null, null,
                TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("newest")]
    [InlineData("price")]
    public async Task GetListingsPage_ShouldOmitSortQueryWhenValueIsBlankOrUnsupported(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&page=1&pageSize=8", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 1,
                  "pageSize": 8,
                  "totalCount": 1,
                  "totalPages": 1
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Tesla", null, sort, null, null, null, null, 1, 8, null, null,
            TestContext.Current.CancellationToken);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    // Mileage ordering exists only on the paged route, so the Home request keeps its year-only
    // sort and never carries a mileage mode.
    [Theory]
    [InlineData("mileage-asc")]
    [InlineData("mileage-desc")]
    public async Task GetListings_ShouldOmitMileageSortBecauseTheHomeRouteHasNoMileageOrdering(string sort)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync(make: null, sort, TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Fact]
    public async Task GetListingsPage_ShouldOmitBlankModelQuery()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 9,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Auto%_ Group", "   ", "year-desc", null, null, null, null, 2, 8, null, null, TestContext.Current.CancellationToken);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeYearBoundsWithMakeModelAndSort()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group&model=Model%25_%203&yearFrom=2022&yearTo=2024&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 3,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Auto%_ Group", "Model%_ 3", "year-desc", 2022, 2024, null, null, 2, 8, null, null, TestContext.Current.CancellationToken);
        Assert.Equal(3, page.TotalCount);
        Assert.Equal(8, Assert.Single(page.Items).Id);
    }

    [Theory]
    [InlineData(2022, null, "?yearFrom=2022&page=1&pageSize=8")]
    [InlineData(null, 2024, "?yearTo=2024&page=1&pageSize=8")]
    [InlineData(1886, 1886, "?yearFrom=1886&yearTo=1886&page=1&pageSize=8")]
    [InlineData(9999, 9999, "?yearFrom=9999&yearTo=9999&page=1&pageSize=8")]
    [InlineData(null, null, "?page=1&pageSize=8")]
    public async Task GetListingsPage_ShouldOmitUnsetYearBounds(
        int? yearFrom,
        int? yearTo,
        string expectedQuery)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal(expectedQuery, request.RequestUri.Query);
            return JsonResponse("""
                {
                  "items": [],
                  "page": 1,
                  "pageSize": 8,
                  "totalCount": 0,
                  "totalPages": 0
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync(null, null, null, yearFrom, yearTo, null, null, 1, 8, null, null, TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepYearBoundsOnEveryRequestedPage()
    {
        var queries = new List<string>();
        using var http = CreateHttpClient(request =>
        {
            queries.Add(request.RequestUri!.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": {{queries.Count}},
                  "pageSize": 1,
                  "totalCount": 2,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            var page = await service.GetListingsPageAsync(null, null, "year-asc", 2022, 2024, null, null, pageNumber, 1, null, null, TestContext.Current.CancellationToken);
            Assert.Equal(8, Assert.Single(page.Items).Id);
        }

        Assert.Equal(2, queries.Count);
        Assert.All(queries, query => Assert.Contains("yearFrom=2022&yearTo=2024", query));
        Assert.Contains("page=1&pageSize=1", queries[0]);
        Assert.Contains("page=2&pageSize=1", queries[1]);
    }

    [Fact]
    public async Task GetListings_ShouldNotSendYearBoundsOnHomeRoute()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse($"[{_cardJson}]");
        });
        var service = new ListingsClient(http);

        var listing = Assert.Single(await service.GetListingsAsync(TestContext.Current.CancellationToken));
        Assert.Equal(8, listing.Id);
    }

    [Fact]
    public async Task GetListingsPage_ShouldForwardFuelAndTransmissionWithExistingFilters()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&sort=year-desc&fuelType=Electric&transmission=Automatic&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", null, null, " Electric ", "Automatic", 2, 8, null, null, TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldForwardEveryFilterInOneRequest()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc&fuelType=Electric&transmission=Automatic&page=2&pageSize=1&mileageFrom=10000&mileageTo=15000", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":1,"totalCount":2,"totalPages":2}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", 2022, 2023, "Electric", "Automatic", 2, 1, 10000, 15000,
            TestContext.Current.CancellationToken);
        Assert.Equal(2, page.TotalCount);
    }

    [Fact]
    public async Task GetListingsPage_ShouldSurfaceBadRequestFromProxy()
    {
        using var http = CreateHttpClient(_ => new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent("""{"title":"Invalid listings filters.","traceId":"trace"}""", Encoding.UTF8, "application/problem+json")
        });

        var exception = await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingsPageAsync(null, null, null, null, null, "Unknown", null, 1, 8, null, null, TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Fact]
    public async Task GetListingMakes_ShouldReadAndNormalizeDistinctValues()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/makes", request.RequestUri!.AbsolutePath);
            return JsonResponse("""["Tesla", "TESLA", "BMW"]""");
        });
        var service = new ListingsClient(http);

        var makes = await service.GetListingMakesAsync(TestContext.Current.CancellationToken);
        Assert.Equal(["BMW", "Tesla"], makes);
    }

    [Fact]
    public async Task GetListingLocations_ShouldRequestLocationsRouteAndNormalizeDistinctValues()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/locations", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse("""["Lviv, Ukraine", "KYIV, Ukraine", "Kyiv, ukraine", "Auto%_Group", ""]""");
        });
        var service = new ListingsClient(http);

        var locations = await service.GetListingLocationsAsync(TestContext.Current.CancellationToken);
        Assert.Equal(["Auto%_Group", "KYIV, Ukraine", "Lviv, Ukraine"], locations);
    }

    [Fact]
    public async Task GetListingLocations_ShouldRejectNullPayload()
    {
        using var http = CreateHttpClient(_ => JsonResponse("null"));
        await Assert.ThrowsAsync<JsonException>(() =>
            new ListingsClient(http).GetListingLocationsAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetListingLocations_ShouldPropagateProxyError()
    {
        using var http = CreateHttpClient(_ => new HttpResponseMessage(HttpStatusCode.BadGateway));
        await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingLocationsAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetListingsPage_ShouldForwardLocationWithEveryOtherFilter()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc&fuelType=Electric&transmission=Automatic&page=2&pageSize=1&mileageFrom=10000&mileageTo=15000&location=Kyiv%2C%20Ukraine", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":1,"totalCount":2,"totalPages":2}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", 2022, 2023, "Electric", "Automatic", 2, 1, 10000, 15000,
            "Kyiv, Ukraine", TestContext.Current.CancellationToken);
        Assert.Equal(2, page.TotalCount);
    }

    [Theory]
    [InlineData("Kyiv, Ukraine", "?page=1&pageSize=8&location=Kyiv%2C%20Ukraine")]
    [InlineData("  Kyiv, Ukraine  ", "?page=1&pageSize=8&location=Kyiv%2C%20Ukraine")]
    [InlineData("Auto%_Group\\x", "?page=1&pageSize=8&location=Auto%25_Group%5Cx")]
    [InlineData("Lviv, Ukraine", "?page=1&pageSize=8&location=Lviv%2C%20Ukraine")]
    public async Task GetListingsPage_ShouldTrimAndEncodeTheLocationQuery(string location, string expectedQuery)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal(expectedQuery, request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, location,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListingsPage_ShouldOmitBlankLocationQuery(string location)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, "year-desc", null, null, null, null, 2, 8, null, null, location,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepLocationOnEveryRequestedPage()
    {
        var queries = new List<string>();
        using var http = CreateHttpClient(request =>
        {
            queries.Add(request.RequestUri!.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": {{queries.Count}},
                  "pageSize": 1,
                  "totalCount": 2,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            var page = await service.GetListingsPageAsync(
                null, null, "year-asc", 2022, 2024, null, null, pageNumber, 1, null, null, "Kyiv, Ukraine",
                TestContext.Current.CancellationToken);
            Assert.Equal(8, Assert.Single(page.Items).Id);
        }

        Assert.Equal(2, queries.Count);
        Assert.All(queries, query => Assert.Contains("location=Kyiv%2C%20Ukraine", query));
        Assert.Contains("page=1&pageSize=1", queries[0]);
        Assert.Contains("page=2&pageSize=1", queries[1]);
    }

    [Fact]
    public async Task GetListingsPage_WithoutLocationOverload_ShouldNotAppendLocationQuery()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&page=1&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, null, null, null, null, null, 1, 8, null, null,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldSurfaceBadRequestFromProxyWhenLocationIsRejected()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Contains("location=NotARealLocation", request.RequestUri!.Query);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent("""{"title":"Invalid listings filters.","traceId":"trace"}""", Encoding.UTF8, "application/problem+json")
            };
        });

        var exception = await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingsPageAsync(
                null, null, null, null, null, "Unknown", null, 1, 8, null, null, "NotARealLocation",
                TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Fact]
    public async Task GetListingsPage_ShouldForwardKeywordWithEveryOtherFilter()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc&fuelType=Electric&transmission=Automatic&page=2&pageSize=1&mileageFrom=10000&mileageTo=15000&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":1,"totalCount":2,"totalPages":2}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", 2022, 2023, "Electric", "Automatic", 2, 1, 10000, 15000,
            "Kyiv, Ukraine", "Auto%_ Group", TestContext.Current.CancellationToken);
        Assert.Equal(2, page.TotalCount);
    }

    [Theory]
    [InlineData("model 3", "?page=1&pageSize=8&q=model%203")]
    [InlineData("  model 3  ", "?page=1&pageSize=8&q=model%203")]
    [InlineData("Auto%_Group\\x", "?page=1&pageSize=8&q=Auto%25_Group%5Cx")]
    [InlineData("a+b/c", "?page=1&pageSize=8&q=a%2Bb%2Fc")]
    public async Task GetListingsPage_ShouldTrimAndEncodeTheKeywordQuery(string keyword, string expectedQuery)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal(expectedQuery, request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, null, keyword,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListingsPage_ShouldOmitBlankKeywordQuery(string keyword)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, "year-desc", null, null, null, null, 2, 8, null, null, null, keyword,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_WithoutKeywordOverload_ShouldNotAppendKeywordQuery()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&page=1&pageSize=8&location=Kyiv%2C%20Ukraine", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, null, null, null, null, null, 1, 8, null, null, "Kyiv, Ukraine",
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepKeywordOnEveryRequestedPage()
    {
        var queries = new List<string>();
        using var http = CreateHttpClient(request =>
        {
            queries.Add(request.RequestUri!.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": {{queries.Count}},
                  "pageSize": 1,
                  "totalCount": 2,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            var page = await service.GetListingsPageAsync(
                null, null, "year-asc", 2022, 2024, null, null, pageNumber, 1, null, null, "Kyiv, Ukraine", "Auto%_Group",
                TestContext.Current.CancellationToken);
            Assert.Equal(8, Assert.Single(page.Items).Id);
        }

        Assert.Equal(2, queries.Count);
        Assert.All(queries, query => Assert.Contains("q=Auto%25_Group", query));
        Assert.Contains("location=Kyiv%2C%20Ukraine", queries[0]);
        Assert.Contains("page=1&pageSize=1", queries[0]);
        Assert.Contains("page=2&pageSize=1", queries[1]);
    }

    // Body type travels like the other enum filters: trimmed, encoded, forwarded verbatim even when
    // the value is not a defined choice, and kept on every requested page.
    [Fact]
    public async Task GetListingsPage_ShouldForwardBodyTypeWithEveryOtherFilter()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=1&mileageFrom=10000&mileageTo=15000&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":1,"totalCount":2,"totalPages":2}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", 2022, 2023, "Electric", "Automatic", 2, 1, 10000, 15000,
            "Kyiv, Ukraine", "Auto%_ Group", "SUV", TestContext.Current.CancellationToken);
        Assert.Equal(2, page.TotalCount);
    }

    [Theory]
    [InlineData("SUV", "?bodyType=SUV&page=1&pageSize=8")]
    [InlineData("  SUV  ", "?bodyType=SUV&page=1&pageSize=8")]
    [InlineData("suv", "?bodyType=suv&page=1&pageSize=8")]
    [InlineData("SUV, Sedan", "?bodyType=SUV%2C%20Sedan&page=1&pageSize=8")]
    public async Task GetListingsPage_ShouldTrimAndEncodeTheBodyTypeQuery(string bodyType, string expectedQuery)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal(expectedQuery, request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, null, null, bodyType,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListingsPage_ShouldOmitBlankBodyTypeQuery(string bodyType)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, "year-desc", null, null, null, null, 2, 8, null, null, null, null, bodyType,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_WithoutBodyTypeOverload_ShouldNotAppendBodyTypeQuery()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?page=1&pageSize=8&location=Kyiv%2C%20Ukraine&q=Auto%25_Group", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, "Kyiv, Ukraine", "Auto%_Group",
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepBodyTypeOnEveryRequestedPage()
    {
        var queries = new List<string>();
        using var http = CreateHttpClient(request =>
        {
            queries.Add(request.RequestUri!.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": {{queries.Count}},
                  "pageSize": 1,
                  "totalCount": 2,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            var page = await service.GetListingsPageAsync(
                null, null, "year-asc", 2022, 2024, null, null, pageNumber, 1, null, null, "Kyiv, Ukraine", "Auto%_Group", "SUV",
                TestContext.Current.CancellationToken);
            Assert.Equal(8, Assert.Single(page.Items).Id);
        }

        Assert.Equal(2, queries.Count);
        Assert.All(queries, query => Assert.Contains("bodyType=SUV", query));
        Assert.Contains("page=1&pageSize=1", queries[0]);
        Assert.Contains("page=2&pageSize=1", queries[1]);
    }

    [Fact]
    public async Task GetListingsPage_ShouldSurfaceBadRequestFromProxyWhenBodyTypeIsRejected()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("?bodyType=Bowling&page=1&pageSize=8", request.RequestUri!.Query);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent("""{"title":"Invalid listings filters.","traceId":"trace"}""", Encoding.UTF8, "application/problem+json")
            };
        });

        var exception = await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingsPageAsync(
                null, null, null, null, null, null, null, 1, 8, null, null, null, null, "Bowling",
                TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Fact]
    public async Task GetListingModels_ShouldRequestMakeScopedRouteAndNormalizeDistinctValues()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/models", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Auto%25_%20Group", request.RequestUri.Query);
            return JsonResponse("""["Model Y", "MODEL Y", "Model 3"]""");
        });
        var service = new ListingsClient(http);

        var models = await service.GetListingModelsAsync("Auto%_ Group", TestContext.Current.CancellationToken);
        Assert.Equal(["Model 3", "Model Y"], models);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListingModels_ShouldRequireMake(string make)
    {
        using var http = CreateHttpClient(_ => JsonResponse("[]"));
        var service = new ListingsClient(http);

        await Assert.ThrowsAsync<ArgumentException>(() =>
            service.GetListingModelsAsync(make, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData(0, 8)]
    [InlineData(1, 0)]
    [InlineData(1, 25)]
    public async Task GetListingsPage_ShouldValidatePagingArguments(int page, int pageSize)
    {
        using var http = CreateHttpClient(_ => JsonResponse("{}"));
        var service = new ListingsClient(http);

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            service.GetListingsPageAsync(null, null, null, null, null, null, null, page, pageSize, null, null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetListingsPage_ShouldRejectNullPayload()
    {
        using var http = CreateHttpClient(_ => JsonResponse("null"));
        await Assert.ThrowsAsync<JsonException>(() =>
            new ListingsClient(http).GetListingsPageAsync(null, null, null, null, null, null, null, 1, 8,
                mileageFrom: null, mileageTo: null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetListingsPage_ShouldAppendMileageBoundsQueries()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&sort=year-desc&page=2&pageSize=8&mileageFrom=0&mileageTo=2147483647", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 2,
                  "pageSize": 8,
                  "totalCount": 3,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync("Tesla", null, "year-desc", null, null, null, null, 2, 8, 0, 2147483647,
            TestContext.Current.CancellationToken);
        Assert.Equal(3, page.TotalCount);
    }

    [Fact]
    public async Task GetListingsPage_ShouldAppendOnlyTheProvidedMileageBound()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?page=1&pageSize=8&mileageFrom=1200", request.RequestUri.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": 1,
                  "pageSize": 8,
                  "totalCount": 1,
                  "totalPages": 1
                }
                """);
        });
        var service = new ListingsClient(http);

        var page = await service.GetListingsPageAsync(null, null, null, null, null, null, null, 1, 8, 1200, null,
            TestContext.Current.CancellationToken);
        Assert.Equal(1, page.TotalCount);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GetListingsPage_ShouldRejectNegativeMileageBounds(bool useFromBound)
    {
        var requests = 0;
        using var http = CreateHttpClient(_ =>
        {
            requests++;
            return JsonResponse("{}");
        });
        var service = new ListingsClient(http);

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            service.GetListingsPageAsync(null, null, null, null, null, null, null, 1, 8,
                mileageFrom: useFromBound ? -1 : null,
                mileageTo: useFromBound ? null : -1,
                TestContext.Current.CancellationToken));
        Assert.Equal(0, requests);
    }

    [Fact]
    public async Task GetListing_ShouldRequestOnlyTheSelectedId()
    {
        var requests = 0;
        using var http = CreateHttpClient(request =>
        {
            requests++;
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Equal("/api/listings/8", request.RequestUri!.AbsolutePath);
            return JsonResponse(_cardJson);
        });
        var listing = await new ListingsClient(http).GetListingAsync(8, TestContext.Current.CancellationToken);

        Assert.NotNull(listing);
        Assert.Equal(8, listing.Id);
        Assert.Equal("Tesla", listing.Make);
        Assert.Equal(1, requests);
    }

    [Fact]
    public async Task GetListing_ShouldReturnNullFor404()
    {
        using var http = CreateHttpClient(_ => new HttpResponseMessage(HttpStatusCode.NotFound));
        Assert.Null(await new ListingsClient(http).GetListingAsync(999, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData("fuelType")]
    [InlineData("transmission")]
    [InlineData("bodyType")]
    public async Task GetListings_ShouldRejectUnsupportedEnumValues(string field)
    {
        var card = JsonNode.Parse(_cardJson)!.AsObject();
        card[field] = "UnknownValue";
        using var http = CreateHttpClient(_ => JsonResponse($"[{card.ToJsonString()}]"));
        await Assert.ThrowsAsync<JsonException>(() =>
            new ListingsClient(http).GetListingsAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetListings_ShouldRejectNullPayload()
    {
        using var http = CreateHttpClient(_ => JsonResponse("null"));
        await Assert.ThrowsAsync<JsonException>(() =>
            new ListingsClient(http).GetListingsAsync(TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ApiErrors_ShouldPropagateInsteadOfBecomingEmptyOrNotFound(bool details)
    {
        using var http = CreateHttpClient(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError));
        var service = new ListingsClient(http);
        await Assert.ThrowsAsync<HttpRequestException>(async () =>
        {
            if (details)
            {
                await service.GetListingAsync(8, TestContext.Current.CancellationToken);
            }
            else
            {
                await service.GetListingsAsync(TestContext.Current.CancellationToken);
            }
        });
    }

    [Fact]
    public async Task GetListing_ShouldPreserveNullableFields()
    {
        var card = JsonNode.Parse(_cardJson)!.AsObject();
        foreach (var field in new[] { "trimOrVariant", "fuelType", "transmission", "bodyType", "location", "imageUrl" })
        {
            card[field] = null;
        }
        using var http = CreateHttpClient(_ => JsonResponse(card.ToJsonString()));
        var listing = await new ListingsClient(http).GetListingAsync(8, TestContext.Current.CancellationToken);

        Assert.NotNull(listing);
        Assert.Null(listing.TrimOrVariant);
        Assert.Null(listing.FuelType);
        Assert.Null(listing.Transmission);
        Assert.Null(listing.BodyType);
        Assert.Null(listing.Location);
        Assert.Null(listing.ImageUrl);
    }

    // Currency and price travel together: the code is trimmed but never re-cased, and an amount is
    // formatted with invariant separators so the API reads exactly the number the screen showed.
    [Fact]
    public async Task GetListingsPage_ShouldForwardCurrencyAndPriceBoundsWithEveryOtherFilter()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&model=Model%203&yearFrom=2022&yearTo=2023&sort=year-desc&fuelType=Electric&transmission=Automatic&bodyType=SUV&page=2&pageSize=1&mileageFrom=10000&mileageTo=15000&location=Kyiv%2C%20Ukraine&q=Auto%25_%20Group&currency=UAH&priceFrom=1000000&priceTo=1520000.5", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":1,"totalCount":2,"totalPages":2}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", "Model 3", "year-desc", 2022, 2023, "Electric", "Automatic", 2, 1, 10000, 15000,
            "Kyiv, Ukraine", "Auto%_ Group", "SUV", "UAH", 1000000m, 1520000.5m,
            TestContext.Current.CancellationToken);
        Assert.Equal(2, page.TotalCount);
    }

    [Theory]
    [InlineData("UAH", "?page=1&pageSize=8&currency=UAH")]
    [InlineData("  UAH  ", "?page=1&pageSize=8&currency=UAH")]
    [InlineData("uah", "?page=1&pageSize=8&currency=uah")]
    [InlineData("UAH,USD", "?page=1&pageSize=8&currency=UAH%2CUSD")]
    public async Task GetListingsPage_ShouldTrimAndEncodeTheCurrencyQuery(string currency, string expectedQuery)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal(expectedQuery, request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, null, null, null, currency, null, null,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task GetListingsPage_ShouldOmitBlankCurrencyQuery(string currency)
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?make=Tesla&sort=year-desc&page=2&pageSize=8", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":2,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            "Tesla", null, "year-desc", null, null, null, null, 2, 8, null, null, null, null, null, currency, null, null,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    // An unset bound is simply absent; a set one keeps its exact fractional part, and zero is a real
    // bound rather than an omitted one.
    [Theory]
    [InlineData(null, null, "")]
    [InlineData("0", null, "&priceFrom=0")]
    [InlineData(null, "0", "&priceTo=0")]
    [InlineData("19999.99", "20000", "&priceFrom=19999.99&priceTo=20000")]
    [InlineData("9999999999.99", "9999999999.99", "&priceFrom=9999999999.99&priceTo=9999999999.99")]
    public async Task GetListingsPage_ShouldFormatPriceBoundsInvariantly(string? priceFromText, string? priceToText, string expectedPriceQuery)
    {
        decimal? priceFrom = priceFromText is null ? null : decimal.Parse(priceFromText, System.Globalization.CultureInfo.InvariantCulture);
        decimal? priceTo = priceToText is null ? null : decimal.Parse(priceToText, System.Globalization.CultureInfo.InvariantCulture);
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal($"?page=1&pageSize=8&currency=USD{expectedPriceQuery}", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, null, null, null, "USD", priceFrom, priceTo,
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task GetListingsPage_ShouldRejectNegativePriceBounds(bool useFromBound)
    {
        var requests = 0;
        using var http = CreateHttpClient(_ =>
        {
            requests++;
            return JsonResponse("{}");
        });
        var service = new ListingsClient(http);

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            service.GetListingsPageAsync(
                null, null, null, null, null, null, null, 1, 8, null, null, null, null, null, "USD",
                priceFrom: useFromBound ? -0.01m : null,
                priceTo: useFromBound ? null : -1m,
                TestContext.Current.CancellationToken));
        Assert.Equal(0, requests);
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepCurrencyAndPriceBoundsOnEveryRequestedPage()
    {
        var queries = new List<string>();
        using var http = CreateHttpClient(request =>
        {
            queries.Add(request.RequestUri!.Query);
            return JsonResponse($$"""
                {
                  "items": [{{_cardJson}}],
                  "page": {{queries.Count}},
                  "pageSize": 1,
                  "totalCount": 2,
                  "totalPages": 2
                }
                """);
        });
        var service = new ListingsClient(http);

        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            var page = await service.GetListingsPageAsync(
                null, null, "year-asc", null, null, null, null, pageNumber, 1, null, null, null, null, null, "EUR", 12000m, 24000m,
                TestContext.Current.CancellationToken);
            Assert.Equal(8, Assert.Single(page.Items).Id);
        }

        Assert.Equal(2, queries.Count);
        Assert.All(queries, query =>
        {
            Assert.Contains("currency=EUR", query);
            Assert.Contains("priceFrom=12000", query);
            Assert.Contains("priceTo=24000", query);
        });
        Assert.Contains("page=1&pageSize=1", queries[0]);
        Assert.Contains("page=2&pageSize=1", queries[1]);
    }

    [Fact]
    public async Task GetListingsPage_WithoutCurrencyOverload_ShouldNotAppendCurrencyOrPriceQuery()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/page", request.RequestUri!.AbsolutePath);
            Assert.Equal("?bodyType=SUV&page=1&pageSize=8&location=Kyiv%2C%20Ukraine&q=Auto%25_Group", request.RequestUri.Query);
            return JsonResponse("""{"items":[],"page":1,"pageSize":8,"totalCount":0,"totalPages":0}""");
        });

        var page = await new ListingsClient(http).GetListingsPageAsync(
            null, null, null, null, null, null, null, 1, 8, null, null, "Kyiv, Ukraine", "Auto%_Group", "SUV",
            TestContext.Current.CancellationToken);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldSurfaceBadRequestFromProxyWhenTheApiRejectsPriceBounds()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("?page=1&pageSize=8&currency=USD&priceFrom=10000000000", request.RequestUri!.Query);
            return new HttpResponseMessage(HttpStatusCode.BadRequest)
            {
                Content = new StringContent(
                    """{"title":"Invalid price range parameters.","traceId":"trace"}""",
                    Encoding.UTF8,
                    "application/problem+json")
            };
        });

        var exception = await Assert.ThrowsAsync<HttpRequestException>(() =>
            new ListingsClient(http).GetListingsPageAsync(
                null, null, null, null, null, null, null, 1, 8, null, null, null, null, null, "USD", 10000000000m, null,
                TestContext.Current.CancellationToken));
        Assert.Equal(HttpStatusCode.BadRequest, exception.StatusCode);
    }

    [Fact]
    public async Task GetListingCurrencies_ShouldRequestTheCurrenciesRouteAndNormalizeDistinctValues()
    {
        using var http = CreateHttpClient(request =>
        {
            Assert.Equal("/api/listings/currencies", request.RequestUri!.AbsolutePath);
            Assert.Equal(string.Empty, request.RequestUri.Query);
            return JsonResponse("""["USD", "usd", "UAH", "", "EUR"]""");
        });

        var currencies = await new ListingsClient(http).GetListingCurrenciesAsync(TestContext.Current.CancellationToken);
        Assert.Equal(["EUR", "UAH", "USD"], currencies);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("{}")]
    public async Task GetListingCurrencies_ShouldRejectAnUnusablePayload(string payload)
    {
        using var http = CreateHttpClient(_ => JsonResponse(payload));
        await Assert.ThrowsAsync<JsonException>(() =>
            new ListingsClient(http).GetListingCurrenciesAsync(TestContext.Current.CancellationToken));
    }

    private static HttpResponseMessage JsonResponse(string json)
    {
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };
    }

    private static HttpClient CreateHttpClient(Func<HttpRequestMessage, HttpResponseMessage> responseFactory)
    {
        return new HttpClient(new StubHttpMessageHandler(responseFactory))
        {
            BaseAddress = new Uri("http://localhost:5133/")
        };
    }

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> responseFactory) : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, HttpResponseMessage> _responseFactory = responseFactory;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return Task.FromResult(_responseFactory(request));
        }
    }
}
