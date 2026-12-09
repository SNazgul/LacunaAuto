using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using LacunaAuto.Core.Listings;
using LacunaAuto.Data.Initialization;
using LacunaAuto.Data.Persistence;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace LacunaAuto.Api.Test;

// Every case in this class builds the API inside the test process. The minimal-hosting entry point can
// resolve only one host at a time, so all host-backed listing cases share one collection and never
// build two hosts at the same moment.
[Collection("ListingsApiHost")]
public sealed class PublicListingsEndpointTests
{
    [Fact]
    public async Task GetListing_ShouldMatchThePublishedCardContract()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(5, true, "Persisted", "Vehicle", isNew: true)], cancellationToken);
        using var client = factory.CreateClient();
        using var detailResponse = await client.GetAsync("/api/listings/5", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailResponse.StatusCode);

        using var detail = JsonDocument.Parse(await detailResponse.Content.ReadAsStringAsync(cancellationToken));
        using var list = JsonDocument.Parse(await client.GetStringAsync("/api/listings", cancellationToken));

        // The details contract is the card contract plus `images`: the same properties in the same
        // order with the same values, so a card and its details screen can never disagree about the
        // listing itself. The ordered photo list is the only addition.
        var card = list.RootElement[0];
        var cardProperties = card.EnumerateObject().Select(property => property.Name).ToList();
        var detailProperties = detail.RootElement.EnumerateObject().Select(property => property.Name).ToList();
        Assert.Equal(new[] { "images" }, detailProperties.Except(cardProperties).ToList());
        Assert.Equal(cardProperties, detailProperties.Except(new[] { "images" }).ToList());
        foreach (var propertyName in cardProperties)
        {
            Assert.Equal(card.GetProperty(propertyName).GetRawText(), detail.RootElement.GetProperty(propertyName).GetRawText());
        }

        // A row that carries only the legacy singleton photo keeps it as the cover and reports no
        // ordered photos - the documented fallback for pre-gallery data.
        Assert.Equal("/images/vehicles/default.svg", detail.RootElement.GetProperty("imageUrl").GetString());
        Assert.Equal(JsonValueKind.Array, detail.RootElement.GetProperty("images").ValueKind);
        Assert.Equal(0, detail.RootElement.GetProperty("images").GetArrayLength());

        Assert.Equal("Persisted", detail.RootElement.GetProperty("make").GetString());
        Assert.Equal("Petrol", detail.RootElement.GetProperty("fuelType").GetString());
        Assert.True(detail.RootElement.GetProperty("isNew").GetBoolean());
    }

    [Theory]
    [InlineData(2)]
    [InlineData(99)]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task GetListing_ShouldNotExposeUnpublishedOrMissingListings(int id)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(2, false, "Hidden", "Vehicle")], cancellationToken);
        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/{id}", cancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task GetListing_ShouldPreserveNullOptionalFields()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(1, true, "Minimal", "Vehicle", trimOrVariant: null,
            fuelType: null, transmissionType: null, location: null, imageUrl: null)], cancellationToken);
        using var client = factory.CreateClient();
        using var document = JsonDocument.Parse(await client.GetStringAsync("/api/listings/1", cancellationToken));
        foreach (var field in new[] { "trimOrVariant", "fuelType", "transmission", "location", "imageUrl" })
        {
            Assert.Equal(JsonValueKind.Null, document.RootElement.GetProperty(field).ValueKind);
        }
    }

    [Fact]
    public async Task GetListings_ShouldExcludeUnpublishedListings()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: false, make: "BMW", model: "X5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Single(listings);
        Assert.Equal(1, listings[0].Id);
    }

    [Fact]
    public async Task GetListings_ShouldFilterByMakeUsingExactCaseInsensitiveMatch()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "Model Y"),
            CreateListing(id: 3, isPublished: true, make: "Tesla Motors", model: "Concept"),
            CreateListing(id: 4, isPublished: false, make: "Tesla", model: "Hidden")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?make=tesla", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal(2, listings.Count);
        Assert.Equal([1, 2], listings.Select(listing => listing.Id));
        Assert.All(listings, listing => Assert.Contains(listing.Make, new[] { "Tesla", "TESLA" }));
    }

    [Fact]
    public async Task GetListings_ShouldFilterByMakeUsingCaseInsensitiveEqualityForSharpS()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "StraßenAuto", model: "Exact"),
            CreateListing(id: 2, isPublished: true, make: "StraßenAuto Plus", model: "Not exact"),
            CreateListing(id: 3, isPublished: false, make: "StraßenAuto", model: "Hidden")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?make=STRAẞENAUTO", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Single(listings);
        Assert.Equal(1, listings[0].Id);
        Assert.Equal("StraßenAuto", listings[0].Make);
    }

    [Theory]
    [InlineData("")]
    [InlineData("?make=")]
    [InlineData("?make=%20%20%20")]
    public async Task GetListings_ShouldTreatMissingOrWhitespaceMakeAsUnfiltered(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5"),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings{querySuffix}", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal(2, listings.Count);
        Assert.Equal([1, 2], listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListings_ShouldTreatPercentAndUnderscoreAsLiteralCharacters()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Auto%_Group", model: "Literal"),
            CreateListing(id: 2, isPublished: true, make: "AutoxAGroup", model: "Wildcard-like"),
            CreateListing(id: 3, isPublished: true, make: "AutoAnyGroup", model: "Wildcard-like")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?make=auto%25_group", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Single(listings);
        Assert.Equal(1, listings[0].Id);
        Assert.Equal("Auto%_Group", listings[0].Make);
    }

    [Fact]
    public async Task GetListings_ShouldReturnEmptyWhenMakeHasNoMatches()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?make=Audi", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Empty(listings);
    }

    [Fact]
    public async Task GetListings_ShouldSortPublishedListingsByYearDescendingThenId()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 4, isPublished: true, make: "Toyota", model: "Corolla", year: 2019),
            CreateListing(id: 3, isPublished: true, make: "Honda", model: "Civic", year: 2022),
            CreateListing(id: 2, isPublished: true, make: "Mazda", model: "3", year: 2022),
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2024),
            CreateListing(id: 5, isPublished: false, make: "Ford", model: "Mustang", year: 2025)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?sort=year-desc", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([1, 2, 3, 4], listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListings_ShouldSortPublishedListingsByYearAscendingThenId()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 4, isPublished: true, make: "Toyota", model: "Corolla", year: 2019),
            CreateListing(id: 3, isPublished: true, make: "Honda", model: "Civic", year: 2022),
            CreateListing(id: 2, isPublished: true, make: "Mazda", model: "3", year: 2022),
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2024),
            CreateListing(id: 5, isPublished: false, make: "Ford", model: "Mustang", year: 2025)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?sort=year-asc", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([4, 2, 3, 1], listings.Select(listing => listing.Id));
    }

    // The unpaged Home contract keeps its year-only sort: the mileage and price modes are page-route
    // values there and fall back to ID ordering like any other unsupported value. The Home route has no
    // currency filter, so a price mode is never a valid Home request.
    [Theory]
    [InlineData("")]
    [InlineData("?sort=")]
    [InlineData("?sort=%20%20")]
    [InlineData("?sort=newest")]
    [InlineData("?sort=mileage-asc")]
    [InlineData("?sort=mileage-desc")]
    [InlineData("?sort=price-asc")]
    [InlineData("?sort=price-desc")]
    public async Task GetListings_ShouldTreatMissingBlankOrUnsupportedSortAsIdOrder(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 3, isPublished: true, make: "Toyota", model: "Corolla", year: 2024),
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2022),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", year: 2023),
            CreateListing(id: 4, isPublished: false, make: "Ford", model: "Mustang", year: 2025)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings{querySuffix}", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([1, 2, 3], listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListings_ShouldComposeMakeFilterAndSortWithYearTieBreaker()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 10, isPublished: true, make: "Tesla", model: "Model 3", year: 2024),
            CreateListing(id: 11, isPublished: true, make: "TESLA", model: "Model Y", year: 2022),
            CreateListing(id: 12, isPublished: true, make: "Tesla", model: "Model S", year: 2024),
            CreateListing(id: 13, isPublished: true, make: "Tesla", model: "Model X", year: 2023),
            CreateListing(id: 14, isPublished: true, make: "BMW", model: "X5", year: 2025),
            CreateListing(id: 15, isPublished: false, make: "Tesla", model: "Roadster", year: 2026)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?make=tesla&sort=year-desc", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([10, 12, 13, 11], listings.Select(listing => listing.Id));
        Assert.All(listings, listing => Assert.Contains(listing.Make, new[] { "Tesla", "TESLA" }));
    }

    [Fact]
    public async Task GetListingsPage_ShouldApplyFilterSortAndPagingBeforeMaterialization()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 10, isPublished: true, make: "Tesla", model: "Model 3", year: 2024),
            CreateListing(id: 11, isPublished: true, make: "TESLA", model: "Model Y", year: 2022),
            CreateListing(id: 12, isPublished: true, make: "Tesla", model: "Model S", year: 2024),
            CreateListing(id: 13, isPublished: true, make: "Tesla", model: "Model X", year: 2023),
            CreateListing(id: 14, isPublished: true, make: "BMW", model: "X5", year: 2025),
            CreateListing(id: 15, isPublished: false, make: "Tesla", model: "Roadster", year: 2026)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?make=tesla&sort=year-desc&page=2&pageSize=2", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.Page);
        Assert.Equal(2, page.PageSize);
        Assert.Equal(4, page.TotalCount);
        Assert.Equal(2, page.TotalPages);
        Assert.Equal([13, 11], page.Items.Select(listing => listing.Id));
    }

    // The Home feed asks for one small window of the whole published catalog, so the paged route has to
    // answer that window together with the totals of a catalog no single request can carry. The catalog
    // below is bigger than the largest page the route may serve, and the unpublished controls around it
    // share its shape so a leak would land inside the ordering rather than at its edge.
    [Fact]
    public async Task GetListingsPage_ShouldAnswerOneHomeSizedWindowOfAPublishedCatalogLargerThanAnyPage()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(BoundedCatalogFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var firstPageResponse = await client.GetAsync("/api/listings/page?page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, firstPageResponse.StatusCode);
        var firstPage = await firstPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPage);
        Assert.Equal(1, firstPage.Page);
        Assert.Equal(8, firstPage.PageSize);
        Assert.Equal(_boundedPublishedCount, firstPage.TotalCount);
        Assert.Equal(17, firstPage.TotalPages);
        Assert.Equal(8, firstPage.Items.Count);
        Assert.Equal(Enumerable.Range(1, 8), firstPage.Items.Select(listing => listing.Id));

        var walkedIds = new List<int>();
        for (var pageNumber = 1; pageNumber <= firstPage.TotalPages; pageNumber++)
        {
            using var pageResponse = await client.GetAsync(
                $"/api/listings/page?page={pageNumber}&pageSize=8", cancellationToken);

            Assert.Equal(HttpStatusCode.OK, pageResponse.StatusCode);
            var page = await pageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(page);
            Assert.Equal(pageNumber, page.Page);
            Assert.Equal(8, page.PageSize);
            Assert.Equal(_boundedPublishedCount, page.TotalCount);
            Assert.Equal(17, page.TotalPages);
            Assert.True(page.Items.Count <= 8, $"page {pageNumber} answered {page.Items.Count} rows");
            Assert.DoesNotContain(page.Items, listing => listing.Id > _boundedPublishedCount);
            walkedIds.AddRange(page.Items.Select(listing => listing.Id));
        }

        // Walking every window reaches each published row exactly once and never an unpublished one.
        Assert.Equal(Enumerable.Range(1, _boundedPublishedCount), walkedIds);

        using var beyondLastResponse = await client.GetAsync("/api/listings/page?page=18&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, beyondLastResponse.StatusCode);
        var beyondLastPage = await beyondLastResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(beyondLastPage);
        Assert.Empty(beyondLastPage.Items);
        Assert.Equal(_boundedPublishedCount, beyondLastPage.TotalCount);
        Assert.Equal(17, beyondLastPage.TotalPages);
    }

    // The same window has to come back every time the same request is made, and ties must keep one order
    // while a caller walks page after page. Every price and mileage value in the fixture is shared by more
    // listings than one page holds, so each tie group is split across page boundaries in both directions.
    [Theory]
    [InlineData("sort=mileage-asc", false, false)]
    [InlineData("sort=mileage-desc", false, true)]
    [InlineData("currency=USD&sort=price-asc", true, false)]
    [InlineData("currency=USD&sort=price-desc", true, true)]
    public async Task GetListingsPage_ShouldKeepTiedRowsInIdOrderAcrossEveryPageOfALargeCatalog(
        string query,
        bool orderByPrice,
        bool descending)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var fixture = BoundedCatalogFixture();
        var published = fixture.Where(listing => listing.IsPublished).ToList();

        // A tie group wider than one page is what makes the ordering claim worth testing at all.
        Assert.Contains(published, listing => published.Count(other => orderByPrice
            ? other.Price == listing.Price
            : other.Mileage == listing.Mileage) > 8);

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(fixture, cancellationToken);

        using var client = factory.CreateClient();
        Func<VehicleListing, decimal> sortKey = listing => orderByPrice ? listing.Price : listing.Mileage;
        var orderedPublished = descending
            ? published.OrderByDescending(sortKey)
            : published.OrderBy(sortKey);
        var expectedIds = orderedPublished
            .ThenBy(listing => listing.Id)
            .Select(listing => listing.Id)
            .ToList();

        var walkedIds = await ReadAllPageIdsAsync(client, query, pageSize: 8, cancellationToken);

        // The price direction flips, the mileage direction flips, the ID tie breaker does not.
        Assert.Equal(expectedIds, walkedIds);
        Assert.Equal(_boundedPublishedCount, walkedIds.Distinct().Count());
        Assert.DoesNotContain(walkedIds, id => id > _boundedPublishedCount);

        // Asking for the same window again answers the same rows in the same order.
        Assert.Equal(walkedIds, await ReadAllPageIdsAsync(client, query, pageSize: 8, cancellationToken));
    }

    // The public unpaged catalog route keeps its contract: every published row in ID order, no page
    // parameters, and no unpublished row - on the same oversized catalog the bounded feed reads.
    [Fact]
    public async Task GetListings_ShouldStillAnswerEveryPublishedRowOfACatalogLargerThanAnyPage()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(BoundedCatalogFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal(_boundedPublishedCount, listings.Count);
        Assert.Equal(Enumerable.Range(1, _boundedPublishedCount), listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldApplyModelFilterWhenMakeIsProvided()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "MODEL 3"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model Y"),
            CreateListing(id: 4, isPublished: true, make: "BMW", model: "Model 3"),
            CreateListing(id: 5, isPublished: false, make: "Tesla", model: "Model 3")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?make=tesla&model=model%203&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
        Assert.All(page.Items, listing => Assert.Equal("Model 3", listing.Model, ignoreCase: true));
    }

    [Fact]
    public async Task GetListingsPage_ShouldTreatPercentAndUnderscoreAsLiteralCharactersInModelFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model%_Special"),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "ModelAASpecial"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "ModelXXSpecial")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?make=tesla&model=model%25_special&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Single(page.Items);
        Assert.Equal(1, page.Items[0].Id);
        Assert.Equal("Model%_Special", page.Items[0].Model);
    }

    [Fact]
    public async Task GetListingsPage_ShouldTreatBlankModelAsUnset()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "Model Y"),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "Model 3")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?make=tesla&model=%20%20%20&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldApplyInclusiveYearBounds()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", year: 2022),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", year: 2023),
            CreateListing(id: 4, isPublished: true, make: "Audi", model: "Q5", year: 2024),
            CreateListing(id: 5, isPublished: false, make: "Ford", model: "Mustang", year: 2023)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?yearFrom=2022&yearTo=2023&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(1, page.TotalPages);
        Assert.Equal([2, 3], page.Items.Select(listing => listing.Id));
        Assert.All(page.Items, listing => Assert.InRange(listing.Year, 2022, 2023));
    }

    [Fact]
    public async Task GetListingsPage_ShouldAcceptASingleYearBoundOnEachSide()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", year: 2022),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", year: 2023)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var lowerBoundOnly = await client.GetAsync("/api/listings/page?yearFrom=2022&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, lowerBoundOnly.StatusCode);
        var lowerBoundPage = await lowerBoundOnly.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(lowerBoundPage);
        Assert.Equal(2, lowerBoundPage.TotalCount);
        Assert.Equal([2, 3], lowerBoundPage.Items.Select(listing => listing.Id));

        using var upperBoundOnly = await client.GetAsync("/api/listings/page?yearTo=2022&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, upperBoundOnly.StatusCode);
        var upperBoundPage = await upperBoundOnly.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(upperBoundPage);
        Assert.Equal(2, upperBoundPage.TotalCount);
        Assert.Equal([1, 2], upperBoundPage.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldAcceptTheDatabaseYearConstraintBoundaries()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Old", model: "First", year: 1886),
            CreateListing(id: 2, isPublished: true, make: "Old", model: "Second", year: 1887),
            CreateListing(id: 3, isPublished: true, make: "New", model: "Last", year: 9999)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var fullRange = await client.GetAsync("/api/listings/page?yearFrom=1886&yearTo=9999&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, fullRange.StatusCode);
        var fullRangePage = await fullRange.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(fullRangePage);
        Assert.Equal(3, fullRangePage.TotalCount);
        Assert.Equal([1, 2, 3], fullRangePage.Items.Select(listing => listing.Id));

        using var oldestYear = await client.GetAsync("/api/listings/page?yearFrom=1886&yearTo=1886&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, oldestYear.StatusCode);
        var oldestYearPage = await oldestYear.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(oldestYearPage);
        Assert.Equal([1], oldestYearPage.Items.Select(listing => listing.Id));
    }

    [Theory]
    [InlineData("&yearFrom=")]
    [InlineData("&yearTo=")]
    [InlineData("&yearFrom=%20%20")]
    [InlineData("&yearTo=%20")]
    [InlineData("&yearFrom=&yearTo=")]
    public async Task GetListingsPage_ShouldTreatMissingOrWhitespaceYearBoundsAsUnbounded(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", year: 2024),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5", year: 2022)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var unfiltered = await client.GetAsync("/api/listings/page?page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, unfiltered.StatusCode);
        var unfilteredPage = await unfiltered.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        using var response = await client.GetAsync($"/api/listings/page?page=1&pageSize=8{querySuffix}", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(unfilteredPage);
        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(unfilteredPage.TotalCount, page.TotalCount);
        Assert.Equal(unfilteredPage.Items.Select(listing => listing.Id), page.Items.Select(listing => listing.Id));
    }

    [Theory]
    [InlineData("&yearFrom=abc")]
    [InlineData("&yearTo=20%2023")]
    [InlineData("&yearFrom=1885")]
    [InlineData("&yearTo=10000")]
    [InlineData("&yearFrom=-1")]
    [InlineData("&yearFrom=2024&yearTo=2023")]
    [InlineData("&yearFrom=1886&yearTo=1885")]
    [InlineData("&yearFrom=2147483647")]
    public async Task GetListingsPage_ShouldReturnProblemDetailsForMalformedOrOutOfRangeYearBounds(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?page=1&pageSize=8{querySuffix}", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("detail").GetString()));
        Assert.True(payload.RootElement.TryGetProperty("traceId", out var traceId));
        Assert.False(string.IsNullOrWhiteSpace(traceId.GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeYearBoundsWithMakeModelSortAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 10, isPublished: true, make: "Tesla", model: "Model 3", year: 2024),
            CreateListing(id: 11, isPublished: true, make: "TESLA", model: "MODEL 3", year: 2022),
            CreateListing(id: 12, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 13, isPublished: true, make: "Tesla", model: "Model Y", year: 2023),
            CreateListing(id: 14, isPublished: true, make: "BMW", model: "Model 3", year: 2023),
            CreateListing(id: 15, isPublished: false, make: "Tesla", model: "Model 3", year: 2024)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var firstPage = await client.GetAsync(
            "/api/listings/page?make=tesla&model=model%203&yearFrom=2022&yearTo=2024&sort=year-desc&page=1&pageSize=1",
            cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPage.StatusCode);
        var firstPagePayload = await firstPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPagePayload);
        Assert.Equal(2, firstPagePayload.TotalCount);
        Assert.Equal(2, firstPagePayload.TotalPages);
        Assert.Equal([10], firstPagePayload.Items.Select(listing => listing.Id));

        using var secondPage = await client.GetAsync(
            "/api/listings/page?make=tesla&model=model%203&yearFrom=2022&yearTo=2024&sort=year-desc&page=2&pageSize=1",
            cancellationToken);
        Assert.Equal(HttpStatusCode.OK, secondPage.StatusCode);
        var secondPagePayload = await secondPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(secondPagePayload);
        Assert.Equal(2, secondPagePayload.TotalCount);
        Assert.Equal(2, secondPagePayload.TotalPages);
        Assert.Equal([11], secondPagePayload.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldPreserveYearSortAndIdTieBreakerInsideYearBounds()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2022),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", year: 2023),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", year: 2022),
            CreateListing(id: 4, isPublished: true, make: "Audi", model: "Q5", year: 2024),
            CreateListing(id: 5, isPublished: true, make: "Ford", model: "Mustang", year: 2025)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var descending = await client.GetAsync("/api/listings/page?yearFrom=2022&yearTo=2024&sort=year-desc&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, descending.StatusCode);
        var descendingPage = await descending.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(descendingPage);
        Assert.Equal(4, descendingPage.TotalCount);
        Assert.Equal([4, 2, 1, 3], descendingPage.Items.Select(listing => listing.Id));

        using var ascending = await client.GetAsync("/api/listings/page?yearFrom=2022&yearTo=2024&sort=year-asc&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, ascending.StatusCode);
        var ascendingPage = await ascending.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(ascendingPage);
        Assert.Equal(4, ascendingPage.TotalCount);
        Assert.Equal([1, 3, 2, 4], ascendingPage.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldReturnZeroTotalsWhenYearBoundsMatchNothing()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", year: 2022)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?yearFrom=2030&yearTo=2031&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(1, page.Page);
        Assert.Equal(0, page.TotalCount);
        Assert.Equal(0, page.TotalPages);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListings_ShouldNotApplyYearBoundsBecauseTheHomeContractHasNoYearFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", year: 2022)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?yearFrom=2030&yearTo=2031", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([1, 2], listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeFuelTransmissionMakeModelSortAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", year: 2022, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic),
            CreateListing(2, true, "Tesla", "Model 3", year: 2024, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic),
            CreateListing(3, true, "Tesla", "Model 3", year: 2023, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic),
            CreateListing(4, true, "Tesla", "Model 3", fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic),
            CreateListing(5, true, "Tesla", "Model 3", fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual),
            CreateListing(6, true, "Tesla", "Model 3", fuelType: null, transmissionType: TransmissionType.Automatic),
            CreateListing(7, true, "Tesla", "Model 3", fuelType: FuelType.Electric, transmissionType: null),
            CreateListing(8, true, "Tesla", "Model Y", fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic),
            CreateListing(9, true, "BMW", "Model 3", fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic),
            CreateListing(10, false, "Tesla", "Model 3", fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?make=tesla&model=model%203&sort=year-desc&fuelType=eLeCtRiC&transmission=aUtOmAtIc&page=2&pageSize=2",
            cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(page);
        Assert.Equal(3, page.TotalCount);
        Assert.Equal(2, page.TotalPages);
        Assert.Equal([1], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeAllFiltersBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", year: 2022, mileage: 10000, fuelType: FuelType.Electric),
            CreateListing(2, true, "Tesla", "Model 3", year: 2023, mileage: 15000, fuelType: FuelType.Electric),
            CreateListing(3, true, "Tesla", "Model 3", year: 2024, mileage: 10000, fuelType: FuelType.Electric),
            CreateListing(4, true, "Tesla", "Model 3", year: 2023, mileage: 30000, fuelType: FuelType.Electric),
            CreateListing(5, true, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual),
            CreateListing(6, true, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Petrol),
            CreateListing(7, true, "Tesla", "Model Y", year: 2023, mileage: 10000, fuelType: FuelType.Electric),
            CreateListing(8, true, "BMW", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric),
            CreateListing(9, false, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric)
        ], cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=tesla&model=model%203&yearFrom=2022&yearTo=2023&mileageFrom=10000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc&sort=year-desc";
        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            using var response = await client.GetAsync($"/api/listings/page?{filters}&page={pageNumber}&pageSize=1", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
            Assert.NotNull(page);
            Assert.Equal(2, page.TotalCount);
            Assert.Equal(2, page.TotalPages);
            Assert.Equal(pageNumber == 1 ? 2 : 1, Assert.Single(page.Items).Id);
        }
    }

    [Fact]
    public async Task GetListingsPage_ShouldTreatBlankFuelAndTransmissionAsUnset()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", fuelType: null, transmissionType: null),
            CreateListing(2, true, "Tesla", "Model 3", fuelType: FuelType.Diesel, transmissionType: TransmissionType.Manual)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?fuelType=%20%20&transmission=&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
    }

    [Theory]
    [InlineData("fuelType=Gas")]
    [InlineData("fuelType=1")]
    [InlineData("transmission=CVT")]
    [InlineData("transmission=1")]
    public async Task GetListingsPage_ShouldRejectUnsupportedFuelAndTransmission(string query)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{query}", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // Body type is optional catalog data: a row that predates the column stays valid and readable,
    // and a body filter narrows only published rows before the count and the page slice.
    [Fact]
    public async Task GetListingsPage_ShouldFilterByBodyTypeBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: BodyType.Sedan),
            CreateListing(2, true, "Tesla", "Model 3", bodyType: BodyType.SUV),
            CreateListing(3, true, "Tesla", "Model 3", bodyType: BodyType.Hatchback),
            CreateListing(4, true, "Tesla", "Model 3", bodyType: BodyType.SUV),
            CreateListing(5, true, "Tesla", "Model 3", bodyType: BodyType.SUV),
            CreateListing(6, true, "Tesla", "Model 3", bodyType: null),
            CreateListing(7, false, "Tesla", "Model 3", bodyType: BodyType.SUV)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var firstPage = await client.GetAsync("/api/listings/page?bodyType=SUV&page=1&pageSize=2", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPage.StatusCode);
        var first = await firstPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(first);
        Assert.Equal(3, first.TotalCount);
        Assert.Equal(2, first.TotalPages);
        Assert.Equal([2, 4], first.Items.Select(listing => listing.Id));

        using var secondPage = await client.GetAsync("/api/listings/page?bodyType=SUV&page=2&pageSize=2", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, secondPage.StatusCode);
        var second = await secondPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(second);
        Assert.Equal(3, second.TotalCount);
        Assert.Equal(2, second.TotalPages);
        Assert.Equal([5], second.Items.Select(listing => listing.Id));
    }

    // A published row with no body type is still part of every unfiltered request and is only
    // excluded once a body type is asked for, which is what keeps pre-migration rows usable.
    [Fact]
    public async Task GetListingsPage_ShouldKeepBodyTypeLessListingsUntilABodyTypeIsRequested()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: null),
            CreateListing(2, true, "Tesla", "Model 3", bodyType: BodyType.SUV)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var unfiltered = await client.GetAsync("/api/listings/page?page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, unfiltered.StatusCode);
        var unfilteredPage = await unfiltered.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(unfilteredPage);
        Assert.Equal(2, unfilteredPage.TotalCount);
        Assert.Equal([1, 2], unfilteredPage.Items.Select(listing => listing.Id));
        Assert.Null(unfilteredPage.Items[0].BodyType);
        Assert.Equal("SUV", unfilteredPage.Items[1].BodyType);

        using var filtered = await client.GetAsync("/api/listings/page?bodyType=SUV&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, filtered.StatusCode);
        var filteredPage = await filtered.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(filteredPage);
        Assert.Equal(1, filteredPage.TotalCount);
        Assert.Equal(2, Assert.Single(filteredPage.Items).Id);
    }

    [Theory]
    [InlineData("bodyType=")]
    [InlineData("bodyType=%20%20")]
    public async Task GetListingsPage_ShouldTreatBlankBodyTypeAsUnset(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: null),
            CreateListing(2, true, "Tesla", "Model 3", bodyType: BodyType.Coupe)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{querySuffix}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
    }

    // The stored label, a trimmed value, and any letter case all resolve to the same choice.
    [Theory]
    [InlineData("bodyType=SUV")]
    [InlineData("bodyType=suv")]
    [InlineData("bodyType=Suv")]
    [InlineData("bodyType=%20sUV%20")]
    public async Task GetListingsPage_ShouldMatchBodyTypeCaseInsensitivelyAfterTrimming(string query)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: BodyType.SUV),
            CreateListing(2, true, "Tesla", "Model 3", bodyType: BodyType.Sedan)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{query}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(page);
        Assert.Equal(1, page.TotalCount);
        Assert.Equal("SUV", Assert.Single(page.Items).BodyType);
    }

    // A body type is a closed enum: a plausible-looking or numeric value must be rejected instead
    // of silently matching nothing or casting onto an undefined member.
    [Theory]
    [InlineData("bodyType=Bowling")]
    [InlineData("bodyType=Hatch")]
    [InlineData("bodyType=SUVs")]
    [InlineData("bodyType=0")]
    [InlineData("bodyType=7")]
    [InlineData("bodyType=SUV,Pickup")]
    public async Task GetListingsPage_ShouldRejectUnsupportedBodyTypeWithProblemDetails(string query)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: BodyType.SUV)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{query}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeBodyTypeWithEveryOtherFilterSortAndKeywordBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            // CreateListing defaults to Petrol, so the rows that must survive the fuel filter are
            // marked Electric explicitly; id 11 stays Petrol as the fuel exclusion case.
            CreateListing(1, true, "Tesla", "Model 3", year: 2022, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.Sedan),
            CreateListing(2, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(3, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.Wagon),
            CreateListing(4, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: null),
            CreateListing(5, false, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(6, true, "Tesla", "Model 3", trimOrVariant: "Base Sport", year: 2024, mileage: 11000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(7, true, "Tesla", "Model Y", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(8, true, "BMW", "X5", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(9, true, "Tesla", "Model 3", year: 2019, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(10, true, "Tesla", "Model 3", year: 2023, mileage: 40000, fuelType: FuelType.Electric, bodyType: BodyType.SUV),
            CreateListing(11, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Petrol, bodyType: BodyType.SUV),
            CreateListing(12, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual, bodyType: BodyType.SUV),
            CreateListing(13, true, "Tesla", "Model 3", year: 2023, mileage: 12000, fuelType: FuelType.Electric, location: "Lviv, Ukraine", bodyType: BodyType.SUV),
            CreateListing(14, true, "Tesla", "Model 3", trimOrVariant: "Long Range", year: 2023, mileage: 12000, fuelType: FuelType.Electric, bodyType: BodyType.SUV)
        ], cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=tesla&model=model%203&yearFrom=2022&yearTo=2024" +
            "&mileageFrom=10000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc" +
            "&bodyType=sUv&location=kyiv%2C%20ukraine&q=base&sort=year-desc";

        using var firstPage = await client.GetAsync($"/api/listings/page?{filters}&page=1&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPage.StatusCode);
        var first = await firstPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(first);
        Assert.Equal(2, first.TotalCount);
        Assert.Equal(2, first.TotalPages);
        Assert.Equal(6, Assert.Single(first.Items).Id);

        using var secondPage = await client.GetAsync($"/api/listings/page?{filters}&page=2&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, secondPage.StatusCode);
        var second = await secondPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(second);
        Assert.Equal(2, second.TotalCount);
        Assert.Equal(2, second.TotalPages);
        Assert.Equal(2, Assert.Single(second.Items).Id);

        // The keyword still narrows the already body-filtered set: only the "Long Range" SUV is left.
        using var keywordPage = await client.GetAsync(
            $"/api/listings/page?bodyType=SUV&q=long%20range&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, keywordPage.StatusCode);
        var keyword = await keywordPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(keyword);
        Assert.Equal(1, keyword.TotalCount);
        Assert.Equal(14, Assert.Single(keyword.Items).Id);
    }

    // Home and Details keep their own unfiltered contract; only the paged route accepts the filter.
    [Fact]
    public async Task GetListings_AndListingDetails_ShouldCarryBodyTypeWithoutAcceptingABodyFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", bodyType: BodyType.SUV),
            CreateListing(2, true, "Tesla", "Model 3", bodyType: BodyType.Sedan),
            CreateListing(3, false, "Tesla", "Model 3", bodyType: BodyType.SUV)
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var homeResponse = await client.GetAsync("/api/listings?bodyType=SUV", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, homeResponse.StatusCode);
        var homeListings = await homeResponse.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);
        Assert.NotNull(homeListings);
        Assert.Equal([1, 2], homeListings.Select(listing => listing.Id));
        Assert.Equal(["SUV", "Sedan"], homeListings.Select(listing => listing.BodyType));

        using var detailResponse = await client.GetAsync("/api/listings/1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailResponse.StatusCode);
        using var detail = JsonDocument.Parse(await detailResponse.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("SUV", detail.RootElement.GetProperty("bodyType").GetString());
    }

    [Fact]
    public async Task GetListingsPage_ShouldReturnEmptyItemsAndFilteredTotalsWhenPageExceedsLastPage()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5"),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?page=2147483647&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2147483647, page.Page);
        Assert.Equal(8, page.PageSize);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(1, page.TotalPages);
        Assert.Empty(page.Items);
    }

    [Theory]
    [InlineData("/api/listings/page?page=0")]
    [InlineData("/api/listings/page?page=-1")]
    [InlineData("/api/listings/page?page=abc")]
    [InlineData("/api/listings/page?pageSize=0")]
    [InlineData("/api/listings/page?pageSize=25")]
    [InlineData("/api/listings/page?pageSize=abc")]
    public async Task GetListingsPage_ShouldReturnProblemDetailsForMalformedOrOutOfRangePagination(string route)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(route, cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid pagination parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.True(payload.RootElement.TryGetProperty("traceId", out var traceId));
        Assert.False(string.IsNullOrWhiteSpace(traceId.GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldReturnProblemDetailsWhenModelIsProvidedWithoutMake()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?model=Model%203&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.True(payload.RootElement.TryGetProperty("traceId", out var traceId));
        Assert.False(string.IsNullOrWhiteSpace(traceId.GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldApplyInclusiveMileageBoundsBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", mileage: 0),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", mileage: 500),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", mileage: 1000),
            CreateListing(id: 4, isPublished: true, make: "BMW", model: "X5", mileage: 1500),
            CreateListing(id: 5, isPublished: true, make: "Audi", model: "Q5", mileage: 25000),
            CreateListing(id: 6, isPublished: true, make: "Audi", model: "Q5", mileage: 26000),
            CreateListing(id: 7, isPublished: false, make: "Ford", model: "Mustang", mileage: 1200)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var firstPageResponse = await client.GetAsync(
            "/api/listings/page?mileageFrom=1000&mileageTo=25000&page=1&pageSize=2", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, firstPageResponse.StatusCode);
        var firstPage = await firstPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPage);
        Assert.Equal([3, 4], firstPage.Items.Select(listing => listing.Id));
        Assert.Equal(3, firstPage.TotalCount);
        Assert.Equal(2, firstPage.TotalPages);

        using var secondPageResponse = await client.GetAsync(
            "/api/listings/page?mileageFrom=1000&mileageTo=25000&page=2&pageSize=2", cancellationToken);
        var secondPage = await secondPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(secondPage);
        Assert.Equal([5], secondPage.Items.Select(listing => listing.Id));
        Assert.Equal(3, secondPage.TotalCount);
        Assert.Equal(2, secondPage.TotalPages);
    }

    [Theory]
    [InlineData("mileageFrom=1500", new int[] { 4, 5, 6 })]
    [InlineData("mileageTo=1000", new int[] { 1, 2, 3 })]
    [InlineData("mileageFrom=0&mileageTo=2147483647", new int[] { 1, 2, 3, 4, 5, 6 })]
    [InlineData("mileageTo=0", new int[] { 1 })]
    [InlineData("mileageFrom=2147483647", new int[] { 6 })]
    public async Task GetListingsPage_ShouldSupportOpenZeroAndMaximumMileageBounds(
        string querySuffix,
        int[] expectedIds)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", mileage: 0),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", mileage: 500),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", mileage: 1000),
            CreateListing(id: 4, isPublished: true, make: "BMW", model: "X5", mileage: 1500),
            CreateListing(id: 5, isPublished: true, make: "Audi", model: "Q5", mileage: 25000),
            CreateListing(id: 6, isPublished: true, make: "Audi", model: "Q5", mileage: 2147483647)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{querySuffix}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(expectedIds, page.Items.Select(listing => listing.Id));
        Assert.Equal(expectedIds.Length, page.TotalCount);
    }

    [Theory]
    [InlineData("")]
    [InlineData("&mileageFrom=")]
    [InlineData("&mileageTo=%20%20")]
    [InlineData("&mileageFrom=&mileageTo=")]
    public async Task GetListingsPage_ShouldTreatMissingOrBlankMileageBoundsAsUnfiltered(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", mileage: 0),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", mileage: 2147483647),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5", mileage: 1000)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{querySuffix}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
        Assert.Equal(2, page.TotalCount);
    }

    [Theory]
    [InlineData("/api/listings/page?mileageFrom=abc&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageTo=abc&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageFrom=-1&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageTo=-5&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageFrom=2147483648&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageTo=99999999999999999999&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageFrom=12.5&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageFrom=1e3&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageTo=%C2%B51000&page=1&pageSize=8")]
    [InlineData("/api/listings/page?mileageFrom=2000&mileageTo=1000&page=1&pageSize=8")]
    public async Task GetListingsPage_ShouldReturnProblemDetailsForMalformedOrInvertedMileageBounds(string route)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(route, cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid mileage range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.True(payload.RootElement.TryGetProperty("detail", out var detail));
        Assert.False(string.IsNullOrWhiteSpace(detail.GetString()));
        Assert.True(payload.RootElement.TryGetProperty("traceId", out var traceId));
        Assert.False(string.IsNullOrWhiteSpace(traceId.GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeMileageBoundsWithPublishedMakeModelAndSortBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021, mileage: 9000),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model 3", year: 2023, mileage: 3000),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model 3", year: 2024, mileage: 20000),
            CreateListing(id: 4, isPublished: true, make: "Tesla", model: "Model Y", year: 2022, mileage: 12000),
            CreateListing(id: 5, isPublished: true, make: "BMW", model: "Model 3", year: 2023, mileage: 11000),
            CreateListing(id: 6, isPublished: true, make: "Tesla", model: "Model 3", year: 2022, mileage: 15000),
            CreateListing(id: 7, isPublished: false, make: "Tesla", model: "Model 3", year: 2020, mileage: 8000)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=tesla&model=model%203&mileageFrom=9000&mileageTo=15000&sort=year-desc&pageSize=1";

        using var firstPageResponse = await client.GetAsync($"/api/listings/page?{filters}&page=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPageResponse.StatusCode);
        var firstPage = await firstPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPage);
        Assert.Equal([6], firstPage.Items.Select(listing => listing.Id));
        Assert.Equal(2, firstPage.TotalCount);
        Assert.Equal(2, firstPage.TotalPages);

        using var secondPageResponse = await client.GetAsync($"/api/listings/page?{filters}&page=2", cancellationToken);
        var secondPage = await secondPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(secondPage);
        Assert.Equal([1], secondPage.Items.Select(listing => listing.Id));
        Assert.Equal(2, secondPage.TotalCount);

        using var beyondLastPageResponse = await client.GetAsync($"/api/listings/page?{filters}&page=3", cancellationToken);
        var beyondLastPage = await beyondLastPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(beyondLastPage);
        Assert.Empty(beyondLastPage.Items);
        Assert.Equal(2, beyondLastPage.TotalCount);
    }

    // Mileage sorting belongs to the paged route only. Both directions break equal-mileage ties
    // with listing ID ascending, and an unpublished listing never enters the ordering even when
    // its mileage would place it in the middle of the sequence.
    [Fact]
    public async Task GetListingsPage_ShouldSortPublishedListingsByMileageAscendingWithIdTieBreaker()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MileageSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?sort=mileage-asc&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(7, page.TotalCount);
        Assert.Equal(1, page.Page);
        Assert.Equal(7, page.Items.Count);
        Assert.Equal([4, 2, 6, 1, 3, 5, 8], page.Items.Select(listing => listing.Id));
        Assert.Equal([2000, 3000, 9000, 15000, 15000, 15000, 20000], page.Items.Select(listing => listing.Mileage));
    }

    [Fact]
    public async Task GetListingsPage_ShouldSortPublishedListingsByMileageDescendingWithIdTieBreaker()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MileageSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?sort=mileage-desc&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(7, page.TotalCount);
        // The mileage direction flips; the equal-mileage tie stays ID ascending.
        Assert.Equal([8, 1, 3, 5, 6, 2, 4], page.Items.Select(listing => listing.Id));
        Assert.Equal([20000, 15000, 15000, 15000, 9000, 3000, 2000], page.Items.Select(listing => listing.Mileage));
    }

    [Fact]
    public async Task GetListingsPage_ShouldOrderByMileageBeforePagingAcrossEveryPage()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MileageSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        var ascendingIds = new List<int>();
        var descendingIds = new List<int>();

        for (var pageNumber = 1; pageNumber <= 3; pageNumber++)
        {
            using var ascendingResponse = await client.GetAsync(
                $"/api/listings/page?sort=mileage-asc&page={pageNumber}&pageSize=3", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, ascendingResponse.StatusCode);
            var ascendingPage = await ascendingResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(ascendingPage);
            Assert.Equal(pageNumber, ascendingPage.Page);
            Assert.Equal(3, ascendingPage.PageSize);
            Assert.Equal(7, ascendingPage.TotalCount);
            Assert.Equal(3, ascendingPage.TotalPages);
            ascendingIds.AddRange(ascendingPage.Items.Select(listing => listing.Id));

            using var descendingResponse = await client.GetAsync(
                $"/api/listings/page?sort=mileage-desc&page={pageNumber}&pageSize=3", cancellationToken);
            var descendingPage = await descendingResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(descendingPage);
            Assert.Equal(7, descendingPage.TotalCount);
            descendingIds.AddRange(descendingPage.Items.Select(listing => listing.Id));
        }

        Assert.Equal([4, 2, 6, 1, 3, 5, 8], ascendingIds);
        Assert.Equal([8, 1, 3, 5, 6, 2, 4], descendingIds);
    }

    // A name the paged route does not order by keeps the default ID order. A price ordering is not in
    // this list because without a currency it is rejected rather than reordered - see the dedicated
    // currency test.
    [Theory]
    [InlineData("?")]
    [InlineData("?sort=")]
    [InlineData("?sort=%20%20")]
    [InlineData("?sort=newest")]
    [InlineData("?sort=price")]
    public async Task GetListingsPage_ShouldTreatMissingBlankOrUnsupportedSortAsIdOrder(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MileageSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page{querySuffix}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal([1, 2, 3, 4, 5, 6, 8], page.Items.Select(listing => listing.Id));
    }

    // Every predicate narrows the published catalog before the mileage ordering runs, and the
    // filtered totals drive pagination.
    [Theory]
    [InlineData("mileage-asc", new[] { 2, 1, 3 })]
    [InlineData("mileage-desc", new[] { 1, 3, 2 })]
    public async Task GetListingsPage_ShouldApplyMileageSortAfterEveryCombinedFilterAndKeyword(string sort, int[] expectedIds)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(2, true, "TESLA", "MODEL 3", "long range", year: 2021, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "KYIV, UKRAINE"),
            CreateListing(3, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(4, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 9000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(5, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual, location: "Kyiv, Ukraine"),
            CreateListing(6, true, "Tesla", "Model 3", "Long Range", year: 2019, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(7, true, "Tesla", "Model Y", "Long Range", year: 2022, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(8, true, "Tesla", "Model 3", "City", year: 2022, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(9, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Lviv, Ukraine"),
            CreateListing(10, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 30000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(11, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 1000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(12, false, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 8000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=TESLA&model=MODEL%203&yearFrom=2020&yearTo=2023" +
            "&mileageFrom=2000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc" +
            "&location=kyiv%2C%20ukraine&q=long%20range";

        using var singlePageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, singlePageResponse.StatusCode);
        var singlePage = await singlePageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(singlePage);
        Assert.Equal(3, singlePage.TotalCount);
        Assert.Equal(1, singlePage.TotalPages);
        Assert.Equal(expectedIds, singlePage.Items.Select(listing => listing.Id));

        // Paging walks the same ordered sequence, so the sort is applied before the offset.
        using var firstPageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=1&pageSize=2", cancellationToken);
        var firstPage = await firstPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPage);
        Assert.Equal(3, firstPage.TotalCount);
        Assert.Equal(2, firstPage.TotalPages);
        Assert.Equal(expectedIds.Take(2), firstPage.Items.Select(listing => listing.Id));

        using var secondPageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=2&pageSize=2", cancellationToken);
        var secondPage = await secondPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(secondPage);
        Assert.Equal(3, secondPage.TotalCount);
        Assert.Equal(2, secondPage.TotalPages);
        Assert.Equal(expectedIds.Skip(2), secondPage.Items.Select(listing => listing.Id));
    }

    // Price ordering belongs to the paged route and to one source currency at a time. Both directions
    // break equal-price ties with listing ID ascending, an unpublished listing never enters the
    // ordering even when its amount would lead it, and the currency that makes the amounts comparable
    // is applied before the ordering runs.
    [Fact]
    public async Task GetListingsPage_ShouldSortCurrencyListingsByPriceAscendingWithIdTieBreaker()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=USD&sort=price-asc&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(6, page.TotalCount);
        Assert.Equal(1, page.Page);
        Assert.Equal(6, page.Items.Count);
        // 3 and 6 tie on 30000.00 and the tie stays ID ascending. The unpublished 5000 USD listing
        // would lead the ascending sequence if publication filtering leaked, and the 30000 EUR listing
        // holds the same amount in a currency this request never asked for.
        Assert.Equal([2, 7, 3, 6, 1, 8], page.Items.Select(listing => listing.Id));
        Assert.Equal([12000m, 27500.50m, 30000m, 30000m, 45000m, 60000m], page.Items.Select(listing => listing.Price));
        Assert.All(page.Items, listing => Assert.Equal("USD", listing.OriginalCurrencyCode));
    }

    [Fact]
    public async Task GetListingsPage_ShouldSortCurrencyListingsByPriceDescendingWithIdTieBreaker()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=USD&sort=price-desc&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(6, page.TotalCount);
        // The amount direction flips; the equal-price tie keeps ID ascending in this direction too.
        Assert.Equal([8, 1, 3, 6, 7, 2], page.Items.Select(listing => listing.Id));
        Assert.Equal([60000m, 45000m, 30000m, 30000m, 27500.50m, 12000m], page.Items.Select(listing => listing.Price));
    }

    [Fact]
    public async Task GetListingsPage_ShouldOrderByPriceBeforePagingAcrossEveryPage()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        var ascendingIds = new List<int>();
        var descendingIds = new List<int>();

        for (var pageNumber = 1; pageNumber <= 3; pageNumber++)
        {
            using var ascendingResponse = await client.GetAsync(
                $"/api/listings/page?currency=USD&sort=price-asc&page={pageNumber}&pageSize=2", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, ascendingResponse.StatusCode);
            var ascendingPage = await ascendingResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(ascendingPage);
            Assert.Equal(pageNumber, ascendingPage.Page);
            Assert.Equal(2, ascendingPage.PageSize);
            Assert.Equal(6, ascendingPage.TotalCount);
            Assert.Equal(3, ascendingPage.TotalPages);
            ascendingIds.AddRange(ascendingPage.Items.Select(listing => listing.Id));

            using var descendingResponse = await client.GetAsync(
                $"/api/listings/page?currency=USD&sort=price-desc&page={pageNumber}&pageSize=2", cancellationToken);
            var descendingPage = await descendingResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(descendingPage);
            Assert.Equal(6, descendingPage.TotalCount);
            descendingIds.AddRange(descendingPage.Items.Select(listing => listing.Id));
        }

        Assert.Equal([2, 7, 3, 6, 1, 8], ascendingIds);
        Assert.Equal([8, 1, 3, 6, 7, 2], descendingIds);

        // A page beyond the ordered catalog stays a valid empty window over the same totals.
        using var beyondLastPageResponse = await client.GetAsync(
            "/api/listings/page?currency=USD&sort=price-asc&page=4&pageSize=2", cancellationToken);
        var beyondLastPage = await beyondLastPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(beyondLastPage);
        Assert.Empty(beyondLastPage.Items);
        Assert.Equal(6, beyondLastPage.TotalCount);
    }

    // Amounts are never ordered across currencies: the same numeric value is a different listing set
    // depending on the source currency the request named, and each ordering only ranks its own rows.
    [Fact]
    public async Task GetListingsPage_ShouldOrderPricesOnlyInsideTheSelectedCurrency()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var usdResponse = await client.GetAsync(
            "/api/listings/page?currency=USD&sort=price-asc&page=1&pageSize=24", cancellationToken);
        var usdPage = await usdResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(usdPage);
        Assert.Equal(6, usdPage.TotalCount);
        Assert.Equal([2, 7, 3, 6, 1, 8], usdPage.Items.Select(listing => listing.Id));
        Assert.DoesNotContain(9, usdPage.Items.Select(listing => listing.Id));
        Assert.DoesNotContain(4, usdPage.Items.Select(listing => listing.Id));

        // 9 holds 12000 EUR, the same amount as the cheapest USD row, and 4 holds 30000 EUR, the same
        // amount as the USD tie. Inside EUR they form their own ordering, and no USD amount is
        // converted into the comparison.
        using var eurResponse = await client.GetAsync(
            "/api/listings/page?currency=EUR&sort=price-asc&page=1&pageSize=24", cancellationToken);
        var eurPage = await eurResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(eurPage);
        Assert.Equal(2, eurPage.TotalCount);
        Assert.Equal([9, 4], eurPage.Items.Select(listing => listing.Id));
        Assert.Equal([12000m, 30000m], eurPage.Items.Select(listing => listing.Price));

        using var eurDescendingResponse = await client.GetAsync(
            "/api/listings/page?currency=EUR&sort=price-desc&page=1&pageSize=24", cancellationToken);
        var eurDescendingPage = await eurDescendingResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(eurDescendingPage);
        Assert.Equal([4, 9], eurDescendingPage.Items.Select(listing => listing.Id));
    }

    // A price ordering is a valid request only together with the currency it compares inside of. An
    // absent or blank currency is rejected with the established listings-filter problem rather than
    // silently answered with some other ordering.
    [Theory]
    [InlineData("sort=price-asc")]
    [InlineData("sort=price-desc")]
    [InlineData("sort=price-asc&currency=")]
    [InlineData("sort=price-desc&currency=%20%20")]
    [InlineData("sort=%20price-asc%20")]
    public async Task GetListingsPage_ShouldRejectPriceSortWithoutACurrency(string filterQuery)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?{filterQuery}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            "Query parameter 'currency' is required when 'sort' requests price ordering.",
            payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // Price ordering is matched by its exact name. An unknown spelling keeps the default ID order
    // like any other unsupported value, and only a price ordering is held to the currency rule.
    [Theory]
    [InlineData("?sort=price")]
    [InlineData("?sort=price_asc")]
    [InlineData("?sort=price-ascending")]
    [InlineData("?sort=PRICE-ASC")]
    public async Task GetListingsPage_ShouldKeepIdOrderForAnUnsupportedSortWithoutCurrency(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page{querySuffix}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(8, page.TotalCount);
        Assert.Equal([1, 2, 3, 4, 6, 7, 8, 9], page.Items.Select(listing => listing.Id));
    }

    // The currency rule belongs to price ordering alone: a year or mileage order is still a complete
    // request without a currency and still ranks the whole published catalog, mixed currencies
    // included.
    [Theory]
    [InlineData("year-asc", new[] { 8, 3, 6, 9, 1, 4, 2, 7 })]
    [InlineData("mileage-asc", new[] { 4, 2, 7, 9, 3, 6, 1, 8 })]
    public async Task GetListingsPage_ShouldKeepYearAndMileageSortValidWithoutACurrency(string sort, int[] expectedIds)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(PriceSortFixture(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?sort={sort}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(8, page.TotalCount);
        Assert.Equal(expectedIds, page.Items.Select(listing => listing.Id));
    }

    // Price ordering runs after every other predicate, and the filtered totals drive the pages it
    // walks. A currency-local price ordering leaves the same-currency rows it filtered out alone and
    // never re-admits an unpublished or filtered-out listing.
    [Theory]
    [InlineData("price-asc", new[] { 2, 4, 1, 3 })]
    [InlineData("price-desc", new[] { 1, 3, 4, 2 })]
    public async Task GetListingsPage_ShouldApplyPriceSortAfterEveryCombinedFilterAndKeyword(string sort, int[] expectedIds)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 30000m, originalCurrencyCode: "USD", mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(2, true, "TESLA", "MODEL 3", "long range", year: 2021, price: 15000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "KYIV, UKRAINE"),
            CreateListing(3, true, "Tesla", "Model 3", "Long Range", year: 2023, price: 30000m, originalCurrencyCode: "USD", mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(4, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 20000m, originalCurrencyCode: "USD", mileage: 9000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(5, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 10000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual, location: "Kyiv, Ukraine"),
            CreateListing(6, true, "Tesla", "Model 3", "Long Range", year: 2019, price: 11000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(7, true, "Tesla", "Model Y", "Long Range", year: 2022, price: 13000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(8, true, "Tesla", "Model 3", "City", year: 2022, price: 14000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(9, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 16000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Lviv, Ukraine"),
            CreateListing(10, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 17000m, originalCurrencyCode: "USD", mileage: 30000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(11, true, "Tesla", "Model 3", "Long Range", year: 2022, price: 1000m, originalCurrencyCode: "EUR", mileage: 5000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(12, false, "Tesla", "Model 3", "Long Range", year: 2022, price: 18000m, originalCurrencyCode: "USD", mileage: 5000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=TESLA&model=MODEL%203&yearFrom=2020&yearTo=2023" +
            "&mileageFrom=2000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc" +
            "&location=kyiv%2C%20ukraine&q=long%20range&currency=usd";

        using var singlePageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, singlePageResponse.StatusCode);
        var singlePage = await singlePageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(singlePage);
        // The 1000 EUR row and the unpublished 18000 USD row would both sit at the front of a naive
        // ascending sequence, so the ordering ran after the currency filter and the published-only set.
        Assert.Equal(4, singlePage.TotalCount);
        Assert.Equal(1, singlePage.TotalPages);
        Assert.Equal(expectedIds, singlePage.Items.Select(listing => listing.Id));
        Assert.All(singlePage.Items, listing => Assert.Equal("USD", listing.OriginalCurrencyCode));

        // Paging walks the same ordered sequence, so the sort is applied before the offset.
        using var firstPageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=1&pageSize=3", cancellationToken);
        var firstPage = await firstPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(firstPage);
        Assert.Equal(4, firstPage.TotalCount);
        Assert.Equal(2, firstPage.TotalPages);
        Assert.Equal(expectedIds.Take(3), firstPage.Items.Select(listing => listing.Id));

        using var secondPageResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&sort={sort}&page=2&pageSize=3", cancellationToken);
        var secondPage = await secondPageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(secondPage);
        Assert.Equal(4, secondPage.TotalCount);
        Assert.Equal(2, secondPage.TotalPages);
        Assert.Equal(expectedIds.Skip(3), secondPage.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingMakes_ShouldReturnDistinctPublishedMakesAcrossAllPages()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "Model Y"),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5"),
            CreateListing(id: 4, isPublished: false, make: "Audi", model: "Q5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        var makes = await client.GetFromJsonAsync<List<string>>("/api/listings/makes", cancellationToken);

        Assert.NotNull(makes);
        Assert.Equal(2, makes.Select(make => make.ToLowerInvariant()).Distinct().Count());
        Assert.Contains(makes, make => string.Equals(make, "tesla", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(makes, make => string.Equals(make, "bmw", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(makes, make => string.Equals(make, "audi", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData("/api/listings/models")]
    [InlineData("/api/listings/models?make=")]
    [InlineData("/api/listings/models?make=%20%20%20")]
    public async Task GetListingModels_ShouldRequireNonBlankMake(string route)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(route, cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid model options filter.", payload.RootElement.GetProperty("title").GetString());
        Assert.True(payload.RootElement.TryGetProperty("traceId", out var traceId));
        Assert.False(string.IsNullOrWhiteSpace(traceId.GetString()));
    }

    [Fact]
    public async Task GetListingModels_ShouldReturnDistinctPublishedModelsForTheSelectedMake()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "MODEL 3"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model Y"),
            CreateListing(id: 4, isPublished: true, make: "BMW", model: "X5"),
            CreateListing(id: 5, isPublished: false, make: "Tesla", model: "Roadster")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        var models = await client.GetFromJsonAsync<List<string>>("/api/listings/models?make=tesla", cancellationToken);

        Assert.NotNull(models);
        Assert.Equal(2, models.Select(model => model.ToLowerInvariant()).Distinct().Count());
        Assert.Contains(models, model => string.Equals(model, "model 3", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(models, model => string.Equals(model, "model y", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(models, model => string.Equals(model, "x5", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(models, model => string.Equals(model, "roadster", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task GetListingModels_ShouldReturnEmptyForUnknownMake()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        var models = await client.GetFromJsonAsync<List<string>>("/api/listings/models?make=NotARealMake", cancellationToken);

        Assert.NotNull(models);
        Assert.Empty(models);
    }

    [Fact]
    public async Task GetListingLocations_ShouldReturnDistinctPublishedLocationsInDeterministicOrder()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Lviv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", location: "Kyiv, Ukraine"),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", location: "  kyiv, UKRAINE  "),
            CreateListing(id: 4, isPublished: true, make: "Audi", model: "Q5", location: "  Auto%_Group "),
            CreateListing(id: 5, isPublished: true, make: "Ford", model: "Mustang", location: null),
            CreateListing(id: 6, isPublished: true, make: "Ford", model: "Focus", location: "   "),
            CreateListing(id: 7, isPublished: true, make: "Ford", model: "Mondeo", location: ""),
            CreateListing(id: 8, isPublished: false, make: "Skoda", model: "Octavia", location: "Odesa, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/locations", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var locations = await response.Content.ReadFromJsonAsync<List<string>>(cancellationToken);

        Assert.NotNull(locations);
        // Case-insensitive deduplication keeps the label of the lowest published listing ID
        // and the result is sorted deterministically. Null and blank labels never appear.
        Assert.Equal(["Auto%_Group", "Kyiv, Ukraine", "Lviv, Ukraine"], locations);
        Assert.DoesNotContain(locations, location => string.Equals(location, "Odesa, Ukraine", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task GetListingLocations_ShouldReturnEmptyArrayWhenNoPublishedListingHasAUsableLocation()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: null),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: " "),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5", location: "Odesa, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        var locations = await client.GetFromJsonAsync<List<string>>("/api/listings/locations", cancellationToken);

        Assert.NotNull(locations);
        Assert.Empty(locations);
    }

    [Theory]
    [InlineData("/api/listings/locations")]
    [InlineData("/api/listings/locations?make=tesla&model=model%203&yearFrom=2030&mileageFrom=999999&fuelType=Electric&transmission=Manual&location=Nowhere&sort=year-desc&page=9&pageSize=1")]
    public async Task GetListingLocations_ShouldIgnoreBrowsingFilterParameters(string route)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        var locations = await client.GetFromJsonAsync<List<string>>(route, cancellationToken);

        Assert.NotNull(locations);
        Assert.Equal(["Kyiv, Ukraine", "Lviv, Ukraine"], locations);
    }

    [Fact]
    public async Task GetListingLocations_ShouldStayDistinctFromTheListingIdRoute()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine")], cancellationToken);

        using var client = factory.CreateClient();
        using var locationsResponse = await client.GetAsync("/api/listings/locations", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, locationsResponse.StatusCode);
        Assert.Equal(["Kyiv, Ukraine"], await locationsResponse.Content.ReadFromJsonAsync<List<string>>(cancellationToken));

        using var detailsResponse = await client.GetAsync("/api/listings/1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailsResponse.StatusCode);
    }

    [Fact]
    public async Task GetListingsPage_ShouldFilterByLocationUsingExactCaseInsensitiveMatch()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "TESLA", model: "Model Y", location: "KYIV, ukraine"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model S", location: "Kyiv, Ukraine region"),
            CreateListing(id: 4, isPublished: true, make: "Tesla", model: "Model X", location: "Lviv, Ukraine"),
            CreateListing(id: 5, isPublished: false, make: "Tesla", model: "Roadster", location: "Kyiv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?location=kyiv%2C%20UKRAINE&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(1, page.TotalPages);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
        Assert.All(page.Items, listing => Assert.Equal("Kyiv, Ukraine", listing.Location, ignoreCase: true));
    }

    [Fact]
    public async Task GetListingsPage_ShouldTreatPercentUnderscoreAndBackslashAsLiteralCharactersInLocationFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Auto%_Group"),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", location: "AutoAnyGroup"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model S", location: "AutoABGroup"),
            CreateListing(id: 4, isPublished: true, make: "Tesla", model: "Model X", location: @"Road\%_Way"),
            CreateListing(id: 5, isPublished: true, make: "Tesla", model: "Model C", location: @"RoadXQWay")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var percentUnderscoreResponse = await client.GetAsync("/api/listings/page?location=auto%25_group&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, percentUnderscoreResponse.StatusCode);
        var percentUnderscorePage = await percentUnderscoreResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(percentUnderscorePage);
        Assert.Equal(1, percentUnderscorePage.TotalCount);
        Assert.Equal([1], percentUnderscorePage.Items.Select(listing => listing.Id));
        Assert.Equal("Auto%_Group", Assert.Single(percentUnderscorePage.Items).Location);

        using var backslashResponse = await client.GetAsync("/api/listings/page?location=road%5C%25_way&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, backslashResponse.StatusCode);
        var backslashPage = await backslashResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(backslashPage);
        Assert.Equal(1, backslashPage.TotalCount);
        Assert.Equal([4], backslashPage.Items.Select(listing => listing.Id));
        Assert.Equal(@"Road\%_Way", Assert.Single(backslashPage.Items).Location);
    }

    [Theory]
    [InlineData("&location=")]
    [InlineData("&location=%20")]
    [InlineData("&location=%20%20%20")]
    public async Task GetListingsPage_ShouldTreatBlankLocationAsUnset(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine"),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5", location: "Odesa, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var unfiltered = await client.GetAsync("/api/listings/page?page=1&pageSize=8", cancellationToken);
        var unfilteredPage = await unfiltered.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        using var response = await client.GetAsync($"/api/listings/page?page=1&pageSize=8{querySuffix}", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(unfilteredPage);
        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(unfilteredPage.Items.Select(listing => listing.Id), page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldReturnEmptyPageForUnknownLocation()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?location=NotARealLocation&page=2&pageSize=3", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.Page);
        Assert.Equal(3, page.PageSize);
        Assert.Equal(0, page.TotalCount);
        Assert.Equal(0, page.TotalPages);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldMatchTrimmedStoredLocationsButNotNullOrBlank()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: null),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model Y", location: ""),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "Model S", location: "   "),
            CreateListing(id: 4, isPublished: true, make: "Tesla", model: "Model X", location: " Kyiv, Ukraine"),
            CreateListing(id: 5, isPublished: true, make: "Tesla", model: "Model C", location: "Kyiv, Ukraine ")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?location=Kyiv%2C%20Ukraine&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(1, page.TotalPages);
        Assert.Equal([4, 5], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldFilterByLocationWithoutMakeOrModel()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Kyiv, Ukraine"),
            CreateListing(id: 3, isPublished: true, make: "Audi", model: "Q5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?location=KYIV%2C%20UKRAINE&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
        Assert.Equal(2, page.TotalCount);
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeLocationWithEveryOtherFilterBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", year: 2022, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(2, true, "Tesla", "Model 3", year: 2023, mileage: 15000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(3, true, "Tesla", "Model 3", year: 2024, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "kyiv, UKRAINE"),
            CreateListing(4, true, "Tesla", "Model 3", year: 2023, mileage: 30000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(5, true, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual, location: "Kyiv, Ukraine"),
            CreateListing(6, true, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(7, true, "Tesla", "Model Y", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(8, true, "BMW", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(9, true, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Lviv, Ukraine"),
            CreateListing(10, false, "Tesla", "Model 3", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine")
        ], cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=tesla&model=model%203&yearFrom=2022&yearTo=2023&mileageFrom=10000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc&location=KYIV%2C%20ukraine&sort=year-desc";
        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            using var response = await client.GetAsync($"/api/listings/page?{filters}&page={pageNumber}&pageSize=1", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
            Assert.NotNull(page);
            Assert.Equal(2, page.TotalCount);
            Assert.Equal(2, page.TotalPages);
            Assert.Equal(pageNumber == 1 ? 2 : 1, Assert.Single(page.Items).Id);
        }

        using var otherLocationResponse = await client.GetAsync(
            "/api/listings/page?make=tesla&model=model%203&yearFrom=2022&yearTo=2023&mileageFrom=10000" +
                "&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc&location=Lviv%2C%20Ukraine" +
                "&sort=year-desc&page=1&pageSize=1",
            cancellationToken);
        Assert.Equal(HttpStatusCode.OK, otherLocationResponse.StatusCode);
        var otherLocationPage = await otherLocationResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(otherLocationPage);
        Assert.Equal(1, otherLocationPage.TotalCount);
        Assert.Equal(1, otherLocationPage.TotalPages);
        Assert.Equal([9], otherLocationPage.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldMatchKeywordInMakeModelTrimOrVariantAndLocation()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Kacar", model: "One", trimOrVariant: "Base", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "Nissan", model: "Oka", trimOrVariant: "Base", location: "Kyiv, Ukraine"),
            CreateListing(id: 3, isPublished: true, make: "Nissan", model: "Two", trimOrVariant: "Super Kab", location: "Kyiv, Ukraine"),
            CreateListing(id: 4, isPublished: true, make: "Nissan", model: "Three", trimOrVariant: "Base", location: "Ankara, Turkiye"),
            CreateListing(id: 5, isPublished: true, make: "Nissan", model: "Four", trimOrVariant: "Base", location: "Kyiv, Ukraine"),
            CreateListing(id: 6, isPublished: false, make: "Kacar", model: "Hidden", trimOrVariant: "Hidden Kab", location: "Ankara, Turkiye")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?q=KA&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(4, page.TotalCount);
        Assert.Equal(1, page.TotalPages);
        Assert.Equal([1, 2, 3, 4], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldNotMatchNullTrimOrLocationAgainstAKeyword()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", trimOrVariant: null, location: null),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", location: "Kyiv, Ukraine"),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5", trimOrVariant: null, location: null)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?q=range&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(1, page.TotalCount);
        Assert.Equal([2], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldTreatPercentUnderscoreAndBackslashAsLiteralCharactersInKeyword()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Auto%_Group"),
            CreateListing(id: 2, isPublished: true, make: "Tesla", model: "AutoAnyGroup"),
            CreateListing(id: 3, isPublished: true, make: "Tesla", model: "AutoABGroup"),
            CreateListing(id: 4, isPublished: true, make: "Tesla", model: "Model X", location: @"Road\%_Way"),
            CreateListing(id: 5, isPublished: true, make: "Tesla", model: @"RoadXQWay"),
            CreateListing(id: 6, isPublished: true, make: "Tesla", model: "Model C", trimOrVariant: @"A\B")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var percentUnderscoreResponse = await client.GetAsync("/api/listings/page?q=auto%25_group&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, percentUnderscoreResponse.StatusCode);
        var percentUnderscorePage = await percentUnderscoreResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(percentUnderscorePage);
        Assert.Equal(1, percentUnderscorePage.TotalCount);
        Assert.Equal([1], percentUnderscorePage.Items.Select(listing => listing.Id));
        Assert.Equal("Auto%_Group", Assert.Single(percentUnderscorePage.Items).Location);

        using var backslashResponse = await client.GetAsync("/api/listings/page?q=road%5C%25_way&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, backslashResponse.StatusCode);
        var backslashPage = await backslashResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(backslashPage);
        Assert.Equal(1, backslashPage.TotalCount);
        Assert.Equal([4], backslashPage.Items.Select(listing => listing.Id));
        Assert.Equal(@"Road\%_Way", Assert.Single(backslashPage.Items).Location);

        using var loneBackslashResponse = await client.GetAsync("/api/listings/page?q=%5C&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, loneBackslashResponse.StatusCode);
        var loneBackslashPage = await loneBackslashResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(loneBackslashPage);
        Assert.Equal(2, loneBackslashPage.TotalCount);
        Assert.Equal([4, 6], loneBackslashPage.Items.Select(listing => listing.Id));
    }

    [Theory]
    [InlineData("&q=")]
    [InlineData("&q=%20")]
    [InlineData("&q=%20%20%20")]
    public async Task GetListingsPage_ShouldTreatBlankKeywordAsUnset(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5"),
            CreateListing(id: 3, isPublished: false, make: "Audi", model: "Q5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var unfiltered = await client.GetAsync("/api/listings/page?page=1&pageSize=8", cancellationToken);
        var unfilteredPage = await unfiltered.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        using var response = await client.GetAsync($"/api/listings/page?page=1&pageSize=8{querySuffix}", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(unfilteredPage);
        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal(unfilteredPage.Items.Select(listing => listing.Id), page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldTrimSurroundingWhitespaceFromKeyword()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3"),
            CreateListing(id: 2, isPublished: true, make: "Tesla Motors", model: "Concept"),
            CreateListing(id: 3, isPublished: true, make: "BMW", model: "X5")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?q=%20%20tesla%20%20&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.TotalCount);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldKeepUnpublishedListingsInvisibleWhenTheirTextMatchesTheKeyword()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: false, make: "Tesla", model: "Model Y", trimOrVariant: "Tesla Hide", location: "Kyiv, Ukraine"),
            CreateListing(id: 3, isPublished: false, make: "Other", model: "Other", location: "Tesla, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?q=tesla&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(1, page.TotalCount);
        Assert.Equal([1], page.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldReturnEmptyPageWhenKeywordMatchesNothing()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/page?q=notAKeyword&page=2&pageSize=3", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(2, page.Page);
        Assert.Equal(3, page.PageSize);
        Assert.Equal(0, page.TotalCount);
        Assert.Equal(0, page.TotalPages);
        Assert.Empty(page.Items);
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeKeywordWithEveryOtherFilterBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", "Long Range", year: 2022, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(2, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 15000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(3, true, "Tesla", "Model 3", "Long Range", year: 2024, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(4, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 30000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(5, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Manual, location: "Kyiv, Ukraine"),
            CreateListing(6, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(7, true, "Tesla", "Model Y", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(8, true, "BMW", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(9, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Lviv, Ukraine"),
            CreateListing(10, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv Region, Ukraine"),
            CreateListing(11, true, "Tesla", "Model 3", "City Range", year: 2023, mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(12, true, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 12000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine"),
            CreateListing(13, false, "Tesla", "Model 3", "Long Range", year: 2023, mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, location: "Kyiv, Ukraine")
        ], cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "make=tesla&model=model%203&yearFrom=2022&yearTo=2023&mileageFrom=10000&mileageTo=15000&fuelType=eLeCtRiC&transmission=aUtOmAtIc&location=KYIV%2C%20ukraine&sort=year-desc";

        using var withoutKeyword = await client.GetAsync($"/api/listings/page?{filters}&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, withoutKeyword.StatusCode);
        var withoutKeywordPage = await withoutKeyword.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(withoutKeywordPage);
        Assert.Equal(4, withoutKeywordPage.TotalCount);
        Assert.Equal([2, 11, 12, 1], withoutKeywordPage.Items.Select(listing => listing.Id));

        for (var pageNumber = 1; pageNumber <= 3; pageNumber++)
        {
            using var response = await client.GetAsync($"/api/listings/page?{filters}&q=LONG&page={pageNumber}&pageSize=1", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(page);
            Assert.Equal(3, page.TotalCount);
            Assert.Equal(3, page.TotalPages);
            Assert.Equal(pageNumber switch
            {
                1 => 2,
                2 => 12,
                _ => 1
            }, Assert.Single(page.Items).Id);
        }
    }

    [Fact]
    public async Task GetListings_ShouldNotApplyKeywordBecauseTheHomeAndDetailsContractsHaveNoKeywordFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var listResponse = await client.GetAsync("/api/listings?q=Bmw", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, listResponse.StatusCode);
        var listings = await listResponse.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([1, 2], listings.Select(listing => listing.Id));

        using var detailResponse = await client.GetAsync("/api/listings/2?q=notAKeyword", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailResponse.StatusCode);
        var detail = await detailResponse.Content.ReadFromJsonAsync<PublicListingCardResponse>(cancellationToken);

        Assert.NotNull(detail);
        Assert.Equal(2, detail.Id);

        using var optionsResponse = await client.GetAsync("/api/listings/locations?q=Bmw", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, optionsResponse.StatusCode);
        using var options = JsonDocument.Parse(await optionsResponse.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal(2, options.RootElement.GetArrayLength());
    }

    [Fact]
    public async Task GetListings_ShouldNotApplyLocationBecauseTheHomeContractHasNoLocationFilter()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine"),
            CreateListing(id: 2, isPublished: true, make: "BMW", model: "X5", location: "Lviv, Ukraine")
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings?location=Kyiv%2C%20Ukraine", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal([1, 2], listings.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListings_ShouldReturnPublishedListingsInIdOrderWithExpectedValues()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(
                id: 3,
                isPublished: false,
                make: "Ford",
                model: "Mustang",
                trimOrVariant: "GT"),
            CreateListing(
                id: 2,
                isPublished: true,
                make: "BMW",
                model: "X5",
                trimOrVariant: "xDrive40i",
                fuelType: FuelType.Petrol,
                transmissionType: TransmissionType.Automatic,
                location: "Lviv, Ukraine",
                imageUrl: "/images/vehicles/bmw-x5.svg",
                isNew: false,
                year: 2022,
                price: 62000m,
                mileage: 25000),
            CreateListing(
                id: 1,
                isPublished: true,
                make: "Tesla",
                model: "Model 3",
                trimOrVariant: "Long Range",
                fuelType: FuelType.Electric,
                transmissionType: TransmissionType.Automatic,
                location: "Kyiv, Ukraine",
                imageUrl: "/images/vehicles/tesla-model-3.svg",
                isNew: true,
                year: 2023,
                price: 45000m,
                mileage: 12000)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var listings = await response.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);

        Assert.NotNull(listings);
        Assert.Equal(2, listings.Count);

        Assert.Equal(1, listings[0].Id);
        Assert.Equal("Tesla", listings[0].Make);
        Assert.Equal("Model 3", listings[0].Model);
        Assert.Equal("Long Range", listings[0].TrimOrVariant);
        Assert.Equal(2023, listings[0].Year);
        Assert.Equal(45000m, listings[0].Price);
        Assert.Equal("USD", listings[0].OriginalCurrencyCode);
        Assert.Equal(12000, listings[0].Mileage);
        Assert.Equal("Electric", listings[0].FuelType);
        Assert.Equal("Automatic", listings[0].Transmission);
        Assert.Equal("Kyiv, Ukraine", listings[0].Location);
        Assert.Equal("/images/vehicles/tesla-model-3.svg", listings[0].ImageUrl);
        Assert.True(listings[0].IsNew);

        Assert.Equal(2, listings[1].Id);
        Assert.Equal("BMW", listings[1].Make);
    }

    [Fact]
    public async Task GetListings_ShouldSerializeNullOptionalFields()
    {
        var cancellationToken = TestContext.Current.CancellationToken;

        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(
                id: 1,
                isPublished: true,
                make: "Tesla",
                model: "Model 3",
                trimOrVariant: null,
                fuelType: null,
                transmissionType: null,
                location: null,
                imageUrl: null,
                isNew: true)
        ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payload = await response.Content.ReadAsStringAsync(cancellationToken);

        Assert.Contains("\"trimOrVariant\":null", payload);
        Assert.Contains("\"fuelType\":null", payload);
        Assert.Contains("\"transmission\":null", payload);
        Assert.Contains("\"bodyType\":null", payload);
        Assert.Contains("\"location\":null", payload);
        Assert.Contains("\"imageUrl\":null", payload);

        var listings = JsonSerializer.Deserialize<List<PublicListingCardResponse>>(
            payload,
            new JsonSerializerOptions(JsonSerializerDefaults.Web));

        Assert.NotNull(listings);
        Assert.Single(listings);

        var listing = listings[0];
        Assert.Equal(1, listing.Id);
        Assert.Null(listing.TrimOrVariant);
        Assert.Null(listing.FuelType);
        Assert.Null(listing.Transmission);
        Assert.Null(listing.BodyType);
        Assert.Null(listing.Location);
        Assert.Null(listing.ImageUrl);
    }

    [Fact]
    public async Task DevelopmentListingsSeeder_ShouldBeIdempotent_WhenRunTwice()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var options = new DbContextOptionsBuilder<LacunaAutoDbContext>()
            .UseInMemoryDatabase($"development-seeder-{Guid.NewGuid()}")
            .Options;

        await using var dbContext = new LacunaAutoDbContext(options);

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);
        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);

        var listings = await dbContext.Listings
            .OrderBy(listing => listing.Id)
            .ToListAsync(cancellationToken);

        Assert.Equal(8, listings.Count);
        Assert.Equal([1, 2, 3, 4, 5, 6, 7, 8], listings.Select(listing => listing.Id));
    }

    // The Development catalog carries a body type on every fixture and spreads them over more than
    // one choice, so the new filter is exercisable without inventing data.
    [Fact]
    public async Task DevelopmentListingsSeeder_ShouldSeedBodyTypesAcrossSeveralChoices()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var options = new DbContextOptionsBuilder<LacunaAutoDbContext>()
            .UseInMemoryDatabase($"development-seeder-body-type-{Guid.NewGuid()}")
            .Options;

        await using var dbContext = new LacunaAutoDbContext(options);

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);

        var listings = await dbContext.Listings
            .OrderBy(listing => listing.Id)
            .ToListAsync(cancellationToken);

        Assert.Equal(8, listings.Count);
        Assert.Equal(
            [
                BodyType.Sedan, BodyType.SUV, BodyType.SUV, BodyType.Sedan,
                BodyType.SUV, BodyType.SUV, BodyType.Coupe, BodyType.SUV
            ],
            listings.Select(listing => listing.BodyType!.Value));
        Assert.True(
            listings.Select(listing => listing.BodyType).Distinct().Count() >= 3,
            "the seeded catalog must cover several body types so the filter is exercised");
    }

    // A currency only enters the option list when a published listing actually uses it, and the
    // options follow the whole published catalog rather than the filters of the current page.
    [Fact]
    public async Task GetListingCurrencies_ShouldReturnDistinctPublishedCurrenciesInSortedOrder()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/currencies", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var currencies = await response.Content.ReadFromJsonAsync<List<string>>(cancellationToken);

        Assert.NotNull(currencies);
        Assert.Equal(["EUR", "UAH", "USD"], currencies);
    }

    // Stored codes keep the spelling the listing carries, are trimmed, and are deduplicated
    // case-insensitively so one currency produces exactly one selectable option.
    [Fact]
    public async Task GetListingCurrencies_ShouldTrimAndDeduplicateStoredCurrenciesCaseInsensitively()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", originalCurrencyCode: "USD"),
            CreateListing(2, true, "BMW", "X5", originalCurrencyCode: "Usd"),
            CreateListing(3, true, "Toyota", "RAV4", originalCurrencyCode: " uAH "),
            CreateListing(4, true, "Audi", "Q5", originalCurrencyCode: "EUR")
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/currencies", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var currencies = await response.Content.ReadFromJsonAsync<List<string>>(cancellationToken);

        Assert.NotNull(currencies);
        Assert.Equal(["EUR", "UAH", "USD"], currencies);
    }

    [Fact]
    public async Task GetListingCurrencies_ShouldReturnEmptyArrayWhenNoPublishedListingHasAUsableCurrency()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, isPublished: true, make: "Tesla", model: "Model 3", originalCurrencyCode: "   "),
            CreateListing(2, isPublished: false, make: "BMW", model: "X5", originalCurrencyCode: "EUR")
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/listings/currencies", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal(0, payload.RootElement.GetArrayLength());
    }

    // The selector must stay usable while other filters narrow the results, exactly like the
    // location options do.
    [Theory]
    [InlineData("?make=Tesla")]
    [InlineData("?page=3&pageSize=1")]
    [InlineData("?bodyType=SUV&fuelType=Electric")]
    [InlineData("?currency=EUR&priceFrom=1000&priceTo=2000")]
    public async Task GetListingCurrencies_ShouldIgnoreBrowsingFilterParameters(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/currencies{querySuffix}", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var currencies = await response.Content.ReadFromJsonAsync<List<string>>(cancellationToken);

        Assert.NotNull(currencies);
        Assert.Equal(["EUR", "UAH", "USD"], currencies);
    }

    [Fact]
    public async Task GetListingCurrencies_ShouldStayDistinctFromTheListingIdRoute()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(9, true, "Tesla", "Model 3")], cancellationToken);

        using var client = factory.CreateClient();
        using var currenciesResponse = await client.GetAsync("/api/listings/currencies", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, currenciesResponse.StatusCode);
        using var detailsResponse = await client.GetAsync("/api/listings/9", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailsResponse.StatusCode);
    }

    // The stored code, a trimmed value, and any letter case all resolve to the same currency, and
    // the request never re-cases the code the catalog stores.
    [Theory]
    [InlineData("currency=USD")]
    [InlineData("currency=usd")]
    [InlineData("currency=%20UsD%20")]
    public async Task GetListingsPage_ShouldFilterByCurrencyCaseInsensitivelyAfterTrimming(string query)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{query}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(4, page.TotalCount);
        Assert.Equal([1, 3, 5, 7], page.Items.Select(listing => listing.Id));
        Assert.All(page.Items, listing => Assert.Equal("USD", listing.OriginalCurrencyCode));
    }

    // The core rule of the slice: an amount is only comparable inside its own currency, so equal
    // numeric prices in two currencies never answer the same price request.
    [Fact]
    public async Task GetListingsPage_ShouldNotMatchAnEqualAmountHeldInAnotherCurrency()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var usdResponse = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=20000&priceTo=20000&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, usdResponse.StatusCode);
        var usdPage = await usdResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(usdPage);
        Assert.Equal(1, usdPage.TotalCount);
        Assert.Equal("USD", Assert.Single(usdPage.Items).OriginalCurrencyCode);

        using var eurResponse = await client.GetAsync(
            "/api/listings/page?currency=EUR&priceFrom=20000&priceTo=20000&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, eurResponse.StatusCode);
        var eurPage = await eurResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(eurPage);
        Assert.Equal(1, eurPage.TotalCount);
        Assert.Equal("EUR", Assert.Single(eurPage.Items).OriginalCurrencyCode);
    }

    // A currency on its own is a complete filter: it narrows the count and the page slice without
    // any price bound.
    [Fact]
    public async Task GetListingsPage_ShouldFilterByCurrencyBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var firstPage = await client.GetAsync("/api/listings/page?currency=EUR&page=1&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPage.StatusCode);
        var first = await firstPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(first);
        Assert.Equal(3, first.TotalCount);
        Assert.Equal(3, first.TotalPages);
        Assert.Equal([2], first.Items.Select(listing => listing.Id));

        using var thirdPage = await client.GetAsync("/api/listings/page?currency=EUR&page=3&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, thirdPage.StatusCode);
        var third = await thirdPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(third);
        Assert.Equal(3, third.TotalCount);
        Assert.Equal([8], third.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldApplyInclusivePriceBoundsBeforeCountAndPaging()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var firstPage = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=20000&priceTo=27000&page=1&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, firstPage.StatusCode);
        var first = await firstPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(first);
        Assert.Equal(2, first.TotalCount);
        Assert.Equal(2, first.TotalPages);
        Assert.Equal([1], first.Items.Select(listing => listing.Id));

        using var secondPage = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=20000&priceTo=27000&page=2&pageSize=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, secondPage.StatusCode);
        var second = await secondPage.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(second);
        Assert.Equal(2, second.TotalCount);
        Assert.Equal([7], second.Items.Select(listing => listing.Id));
    }

    // Each bound is optional on its own, zero is a legal lower bound, and a single listing sitting
    // exactly on a bound is included.
    [Theory]
    [InlineData("priceFrom=0", new[] { 1, 3, 5, 7 })]
    [InlineData("priceFrom=20000", new[] { 1, 3, 7 })]
    [InlineData("priceTo=20000", new[] { 1, 5 })]
    [InlineData("priceFrom=20000.01&priceTo=20000.01", new int[] { })]
    public async Task GetListingsPage_ShouldSupportOpenAndExactPriceBounds(string priceQuery, int[] expectedIds)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?currency=USD&{priceQuery}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(expectedIds, page.Items.Select(listing => listing.Id));
        Assert.Equal(expectedIds.Length, page.TotalCount);
    }

    [Fact]
    public async Task GetListingsPage_ShouldCompareFractionalPriceBoundsAgainstTheStoredAmount()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", price: 19999.99m, originalCurrencyCode: "USD"),
            CreateListing(2, true, "BMW", "X5", price: 20000m, originalCurrencyCode: "USD"),
            CreateListing(3, true, "Audi", "Q5", price: 20000.01m, originalCurrencyCode: "USD")
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=19999.99&priceTo=20000&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal([1, 2], page.Items.Select(listing => listing.Id));
    }

    [Theory]
    [InlineData("currency=")]
    [InlineData("currency=%20%20")]
    [InlineData("priceFrom=")]
    [InlineData("priceTo=%20")]
    [InlineData("currency=&priceFrom=&priceTo=")]
    public async Task GetListingsPage_ShouldTreatBlankCurrencyAndPriceBoundsAsUnset(string querySuffix)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?{querySuffix}&page=1&pageSize=24", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Equal(8, page.TotalCount);
        Assert.Equal([1, 2, 3, 4, 5, 6, 7, 8], page.Items.Select(listing => listing.Id));
    }

    // A well-formed currency nobody uses is an empty result, not an error: the code is valid, it
    // simply matches no published listing.
    [Fact]
    public async Task GetListingsPage_ShouldReturnEmptyPageForACurrencyNoListingUses()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=JPY&priceFrom=1000&priceTo=9000&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

        Assert.NotNull(page);
        Assert.Empty(page.Items);
        Assert.Equal(0, page.TotalCount);
        Assert.Equal(0, page.TotalPages);
    }

    // A price amount has no meaning outside a currency, so a bound never travels without one.
    [Theory]
    [InlineData("priceFrom=1000")]
    [InlineData("priceTo=1000")]
    [InlineData("priceFrom=1000&priceTo=2000")]
    [InlineData("currency=%20%20&priceFrom=1000")]
    public async Task GetListingsPage_ShouldRejectPriceBoundsWithoutACurrency(string priceQuery)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{priceQuery}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            "Query parameter 'currency' is required when 'priceFrom' or 'priceTo' is provided.",
            payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // The currency column is char(3), so a request code must have the same shape. A plausible
    // longer or shorter value is rejected rather than truncated or guessed at.
    [Theory]
    [InlineData("currency=EURO")]
    [InlineData("currency=US")]
    [InlineData("currency=U")]
    [InlineData("currency=123")]
    [InlineData("currency=U$D")]
    [InlineData("currency=USD,EUR")]
    [InlineData("currency=%24%24%24")]
    public async Task GetListingsPage_ShouldRejectMalformedCurrencyWithProblemDetails(string query)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync($"/api/listings/page?{query}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid listings filters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal("Query parameter 'currency' must be a 3-letter currency code.", payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // A negative amount is not a price: the bound is rejected with its own detail instead of being
    // read as an absolute value.
    [Theory]
    [InlineData("priceFrom=-1")]
    [InlineData("priceTo=-0.01")]
    public async Task GetListingsPage_ShouldRejectNegativePriceBounds(string priceQuery)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?currency=USD&{priceQuery}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid price range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            $"Query parameter '{priceQuery.Split('=')[0]}' must be greater than or equal to 0.",
            payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // The persisted column is numeric(12,2): an accepted bound has at most two fractional digits and
    // at most ten whole digits. Grouping separators, exponent notation, a third decimal, and an
    // eleventh whole digit are all rejected rather than rounded into the stored shape.
    [Theory]
    [InlineData("priceFrom=abc")]
    [InlineData("priceFrom=1e4")]
    [InlineData("priceFrom=1,000")]
    [InlineData("priceFrom=1.000")]
    [InlineData("priceTo=1000.999")]
    [InlineData("priceFrom=20000.001")]
    [InlineData("priceFrom=10000000000")]
    [InlineData("priceTo=9999999999.999")]
    [InlineData("priceFrom=99999999999.99")]
    [InlineData("priceFrom=9999999999.99&priceTo=10000000000")]
    public async Task GetListingsPage_ShouldRejectMalformedOrOverflowingPriceBounds(string priceQuery)
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            $"/api/listings/page?currency=USD&{priceQuery}&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid price range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Contains("9999999999.99", payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    // The upper edge of numeric(12,2) is 9999999999.99: exactly ten whole digits and two fractional
    // digits. That value must be accepted and must match a listing stored with it, while one more
    // whole digit must be rejected instead of silently rounding.
    [Fact]
    public async Task GetListingsPage_ShouldAcceptAndMatchTheNumericTwelveTwoUpperEdge()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(
        [
            CreateListing(1, true, "Tesla", "Model 3", price: 9999999999.99m, originalCurrencyCode: "USD"),
            CreateListing(2, true, "BMW", "X5", price: 9999999999.98m, originalCurrencyCode: "USD"),
            CreateListing(3, true, "Audi", "Q5", price: 100m, originalCurrencyCode: "USD")
        ], cancellationToken);

        using var client = factory.CreateClient();
        using var upperEdge = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=9999999999.99&priceTo=9999999999.99&page=1&pageSize=8",
            cancellationToken);
        Assert.Equal(HttpStatusCode.OK, upperEdge.StatusCode);
        var upperEdgePage = await upperEdge.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(upperEdgePage);
        Assert.Equal(1, upperEdgePage.TotalCount);
        Assert.Equal(9999999999.99m, Assert.Single(upperEdgePage.Items).Price);

        using var openUpperBound = await client.GetAsync(
            "/api/listings/page?currency=USD&priceTo=9999999999.99&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, openUpperBound.StatusCode);
        var openPage = await openUpperBound.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(openPage);
        Assert.Equal([1, 2, 3], openPage.Items.Select(listing => listing.Id));
    }

    [Fact]
    public async Task GetListingsPage_ShouldRejectOneWholeDigitAboveTheNumericTwelveTwoUpperEdge()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync([CreateListing(1, true, "Tesla", "Model 3", price: 100m)], cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=10000000000&priceTo=10000000000.99&page=1&pageSize=8",
            cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid price range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            "Query parameter 'priceFrom' must be less than or equal to 9999999999.99.",
            payload.RootElement.GetProperty("detail").GetString());
    }

    [Fact]
    public async Task GetListingsPage_ShouldRejectInvertedPriceBounds()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var response = await client.GetAsync(
            "/api/listings/page?currency=USD&priceFrom=27000&priceTo=20000&page=1&pageSize=8", cancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        Assert.Equal("Invalid price range parameters.", payload.RootElement.GetProperty("title").GetString());
        Assert.Equal(
            "Query parameter 'priceFrom' must be less than or equal to 'priceTo'.",
            payload.RootElement.GetProperty("detail").GetString());
        Assert.False(string.IsNullOrWhiteSpace(payload.RootElement.GetProperty("traceId").GetString()));
    }

    [Fact]
    public async Task GetListingsPage_ShouldComposeCurrencyAndPriceBoundsWithEveryOtherFilterSortAndKeyword()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        const string filters = "currency=usd&priceFrom=20000&priceTo=35000&yearFrom=2022&yearTo=2023" +
            "&fuelType=Petrol&transmission=Automatic&bodyType=SUV&sort=year-desc";
        var expectedOrder = new[] { 3, 7 };
        for (var pageNumber = 1; pageNumber <= 2; pageNumber++)
        {
            using var response = await client.GetAsync(
                $"/api/listings/page?{filters}&page={pageNumber}&pageSize=1", cancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var page = await response.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
            Assert.NotNull(page);
            Assert.Equal(2, page.TotalCount);
            Assert.Equal(2, page.TotalPages);
            Assert.Equal(expectedOrder[pageNumber - 1], Assert.Single(page.Items).Id);
        }

        using var narrowedResponse = await client.GetAsync(
            $"/api/listings/page?{filters}&location=Odesa%2C%20Ukraine&q=CR-V&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, narrowedResponse.StatusCode);
        var narrowed = await narrowedResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(narrowed);
        Assert.Equal(1, narrowed.TotalCount);
        Assert.Equal([7], narrowed.Items.Select(listing => listing.Id));
    }

    // Filtering by a source currency never rewrites a card: every returned listing keeps its own
    // stored amount and code, and nothing is converted or relabelled.
    [Fact]
    public async Task GetListingsPage_ShouldKeepEachCardPriceAndCurrencyExactlyAsStored()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var filteredResponse = await client.GetAsync(
            "/api/listings/page?currency=UAH&priceFrom=1000000&priceTo=2000000&page=1&pageSize=8", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, filteredResponse.StatusCode);
        var filtered = await filteredResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(filtered);
        Assert.Equal(1, filtered.TotalCount);
        Assert.Equal(1520000m, Assert.Single(filtered.Items).Price);
        Assert.Equal("UAH", filtered.Items[0].OriginalCurrencyCode);

        using var allResponse = await client.GetAsync("/api/listings/page?page=1&pageSize=24", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, allResponse.StatusCode);
        var all = await allResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);
        Assert.NotNull(all);
        Assert.Equal(8, all.TotalCount);
        Assert.Equal(["USD", "EUR", "USD", "UAH", "USD", "EUR", "USD", "EUR"], all.Items.Select(listing => listing.OriginalCurrencyCode));
        Assert.Equal([20000m, 20000m, 35000m, 1520000m, 5000m, 12000m, 27000m, 24000m], all.Items.Select(listing => listing.Price));
    }

    // Home and details keep their existing contract: they carry the original currency on the card
    // but accept no currency or price parameter.
    [Fact]
    public async Task GetListings_AndListingDetails_ShouldNotApplyCurrencyOrPriceFilters()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await factory.SeedAsync(MixedCurrencyCatalog(), cancellationToken);

        using var client = factory.CreateClient();
        using var homeResponse = await client.GetAsync(
            "/api/listings?currency=EUR&priceFrom=999999&priceTo=1", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, homeResponse.StatusCode);
        var homeListings = await homeResponse.Content.ReadFromJsonAsync<List<PublicListingCardResponse>>(cancellationToken);
        Assert.NotNull(homeListings);
        Assert.Equal(8, homeListings.Count);
        Assert.Equal([1, 2, 3, 4, 5, 6, 7, 8], homeListings.Select(listing => listing.Id));
        Assert.Equal("UAH", homeListings[3].OriginalCurrencyCode);
        Assert.Equal(1520000m, homeListings[3].Price);

        using var detailResponse = await client.GetAsync(
            "/api/listings/6?currency=USD&priceFrom=1&priceTo=2", cancellationToken);
        Assert.Equal(HttpStatusCode.OK, detailResponse.StatusCode);
        var detail = await detailResponse.Content.ReadFromJsonAsync<PublicListingCardResponse>(cancellationToken);
        Assert.NotNull(detail);
        Assert.Equal(12000m, detail.Price);
        Assert.Equal("EUR", detail.OriginalCurrencyCode);
    }

    // The Development catalog is the fixture the browser suite runs against, so it must really
    // carry more than one original currency for the new filter to be exercisable.
    [Fact]
    public async Task DevelopmentListingsSeeder_ShouldSeedSeveralOriginalCurrencies()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var options = new DbContextOptionsBuilder<LacunaAutoDbContext>()
            .UseInMemoryDatabase($"development-seeder-currency-{Guid.NewGuid()}")
            .Options;

        await using var dbContext = new LacunaAutoDbContext(options);

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);

        var listings = await dbContext.Listings
            .OrderBy(listing => listing.Id)
            .ToListAsync(cancellationToken);

        Assert.Equal(8, listings.Count);
        Assert.Equal(["USD", "EUR", "UAH", "EUR", "UAH", "USD", "USD", "USD"], listings.Select(listing => listing.OriginalCurrencyCode));
        Assert.True(
            listings.Select(listing => listing.OriginalCurrencyCode).Distinct().Count() >= 3,
            "the seeded catalog must cover several original currencies so the currency filter is exercised");
    }

    // One published catalog shared by the currency and price cases: the same numeric amount appears
    // in more than one currency, and one listing that would match every price bound is unpublished.
    private static List<VehicleListing> MixedCurrencyCatalog()
    {
        return
        [
            CreateListing(1, true, "Tesla", "Model 3", year: 2022, price: 20000m, originalCurrencyCode: "USD", mileage: 10000, fuelType: FuelType.Electric, transmissionType: TransmissionType.Automatic, bodyType: BodyType.Sedan, location: "Kyiv, Ukraine"),
            CreateListing(2, true, "BMW", "X5", year: 2021, price: 20000m, originalCurrencyCode: "EUR", mileage: 25000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, bodyType: BodyType.SUV, location: "Lviv, Ukraine"),
            CreateListing(3, true, "Audi", "Q5", year: 2023, price: 35000m, originalCurrencyCode: "USD", mileage: 5000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, bodyType: BodyType.SUV, location: "Kyiv, Ukraine"),
            CreateListing(4, true, "Toyota", "RAV4", year: 2023, price: 1520000m, originalCurrencyCode: "UAH", mileage: 8000, fuelType: FuelType.Hybrid, transmissionType: TransmissionType.Automatic, bodyType: BodyType.SUV, location: "Odesa, Ukraine"),
            CreateListing(5, true, "Ford", "Mustang", year: 2022, price: 5000m, originalCurrencyCode: "USD", mileage: 15000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Manual, bodyType: BodyType.Coupe, location: "Lviv, Ukraine"),
            CreateListing(6, true, "Mercedes-Benz", "C-Class", year: 2020, price: 12000m, originalCurrencyCode: "EUR", mileage: 35000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, bodyType: BodyType.Sedan, location: "Dnipro, Ukraine"),
            CreateListing(7, true, "Honda", "CR-V", year: 2023, price: 27000m, originalCurrencyCode: "USD", mileage: 6000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Automatic, bodyType: BodyType.SUV, location: "Odesa, Ukraine"),
            CreateListing(8, true, "Volkswagen", "Tiguan", year: 2022, price: 24000m, originalCurrencyCode: "EUR", mileage: 18000, fuelType: FuelType.Diesel, transmissionType: TransmissionType.Automatic, bodyType: BodyType.SUV, location: "Kharkiv, Ukraine"),
            CreateListing(9, false, "Lada", "Vesta", year: 2023, price: 22000m, originalCurrencyCode: "USD", mileage: 7000, fuelType: FuelType.Petrol, transmissionType: TransmissionType.Manual, bodyType: BodyType.Sedan, location: "Kyiv, Ukraine")
        ];
    }

    // A published catalog wider than the largest page any single request may carry (132 rows against a
    // 24-row maximum) with unpublished controls in the same shape. Price and mileage repeat on purpose:
    // each value is shared by more listings than one page holds, so every tie straddles a page boundary.
    private const int _boundedPublishedCount = 132;

    private static List<VehicleListing> BoundedCatalogFixture()
    {
        var listings = new List<VehicleListing>();

        for (var id = 1; id <= _boundedPublishedCount + 8; id++)
        {
            listings.Add(CreateListing(
                id: id,
                isPublished: id <= _boundedPublishedCount,
                make: id % 2 == 0 ? "Bulk Motors" : "BULK MOTORS",
                model: $"Model {id}",
                year: 2015 + (id % 5),
                price: 1000m + (id % 11) * 100m,
                originalCurrencyCode: "USD",
                mileage: (id % 7) * 1000));
        }

        return listings;
    }

    // Walks every page the route reports for one query so a case can compare the whole ordering the
    // windows add up to, and not only the first window.
    private static async Task<List<int>> ReadAllPageIdsAsync(
        HttpClient client,
        string query,
        int pageSize,
        CancellationToken cancellationToken)
    {
        var ids = new List<int>();
        var totalPages = 1;

        for (var pageNumber = 1; pageNumber <= totalPages; pageNumber++)
        {
            using var pageResponse = await client.GetAsync(
                $"/api/listings/page?page={pageNumber}&pageSize={pageSize}&{query}", cancellationToken);

            Assert.Equal(HttpStatusCode.OK, pageResponse.StatusCode);
            var page = await pageResponse.Content.ReadFromJsonAsync<PublicListingsPageResponse>(cancellationToken);

            Assert.NotNull(page);
            Assert.Equal(pageNumber, page.Page);
            Assert.Equal(pageSize, page.PageSize);
            Assert.Equal(_boundedPublishedCount, page.TotalCount);
            Assert.True(page.Items.Count <= pageSize, $"page {pageNumber} answered {page.Items.Count} rows");
            ids.AddRange(page.Items.Select(listing => listing.Id));
            totalPages = page.TotalPages;
        }

        return ids;
    }

    // One published catalog shared by the price-ordering cases: 3 and 6 tie on 30000.00 USD, 4 and 9
    // hold 30000 EUR and 12000 EUR so the same amounts exist in another currency, and the unpublished
    // 5000 USD listing would lead an ascending sequence if publication filtering ever leaked.
    private static List<VehicleListing> PriceSortFixture()
    {
        return
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021, price: 45000m, originalCurrencyCode: "USD", mileage: 15000),
            CreateListing(id: 2, isPublished: true, make: "Honda", model: "Civic", year: 2024, price: 12000m, originalCurrencyCode: "USD", mileage: 3000),
            CreateListing(id: 3, isPublished: true, make: "Mazda", model: "3", year: 2019, price: 30000m, originalCurrencyCode: "USD", mileage: 9000),
            CreateListing(id: 4, isPublished: true, make: "Kia", model: "Rio", year: 2022, price: 30000m, originalCurrencyCode: "EUR", mileage: 2000),
            CreateListing(id: 5, isPublished: false, make: "BMW", model: "X5", year: 2023, price: 5000m, originalCurrencyCode: "USD", mileage: 15000),
            CreateListing(id: 6, isPublished: true, make: "Toyota", model: "Corolla", year: 2020, price: 30000m, originalCurrencyCode: "USD", mileage: 9000),
            CreateListing(id: 7, isPublished: true, make: "Ford", model: "Mustang", year: 2025, price: 27500.50m, originalCurrencyCode: "USD", mileage: 3000),
            CreateListing(id: 8, isPublished: true, make: "Audi", model: "Q5", year: 2018, price: 60000m, originalCurrencyCode: "USD", mileage: 20000),
            CreateListing(id: 9, isPublished: true, make: "Skoda", model: "Octavia", year: 2020, price: 12000m, originalCurrencyCode: "EUR", mileage: 8500)
        ];
    }

    // One published catalog shared by the mileage-ordering cases: three listings tie on 15000 km,
    // and the unpublished 3000 km listing must never appear in the ordering.
    private static List<VehicleListing> MileageSortFixture()
    {
        return
        [
            CreateListing(id: 1, isPublished: true, make: "Tesla", model: "Model 3", year: 2021, mileage: 15000),
            CreateListing(id: 2, isPublished: true, make: "Honda", model: "Civic", year: 2024, mileage: 3000),
            CreateListing(id: 3, isPublished: true, make: "Mazda", model: "3", year: 2019, mileage: 15000),
            CreateListing(id: 4, isPublished: true, make: "Kia", model: "Rio", year: 2022, mileage: 2000),
            CreateListing(id: 5, isPublished: true, make: "BMW", model: "X5", year: 2023, mileage: 15000),
            CreateListing(id: 6, isPublished: true, make: "Toyota", model: "Corolla", year: 2020, mileage: 9000),
            CreateListing(id: 7, isPublished: false, make: "Ford", model: "Mustang", year: 2025, mileage: 3000),
            CreateListing(id: 8, isPublished: true, make: "Audi", model: "Q5", year: 2018, mileage: 20000)
        ];
    }

    private static VehicleListing CreateListing(
        int id,
        bool isPublished,
        string make,
        string model,
        string? trimOrVariant = "Base",
        int year = 2023,
        decimal price = 10000m,
        string originalCurrencyCode = "USD",
        int mileage = 1000,
        FuelType? fuelType = FuelType.Petrol,
        TransmissionType? transmissionType = TransmissionType.Automatic,
        string? location = "Kyiv, Ukraine",
        string? imageUrl = "/images/vehicles/default.svg",
        bool isNew = false,
        BodyType? bodyType = null)
    {
        return new VehicleListing
        {
            Id = id,
            Make = make,
            Model = model,
            TrimOrVariant = trimOrVariant,
            Year = year,
            Price = price,
            OriginalCurrencyCode = originalCurrencyCode,
            Mileage = mileage,
            FuelType = fuelType,
            Transmission = transmissionType,
            BodyType = bodyType,
            Location = location,
            ImageUrl = imageUrl,
            IsNew = isNew,
            IsPublished = isPublished
        };
    }

    private sealed class PublicListingCardResponse
    {
        public int Id { get; init; }

        public string Make { get; init; } = string.Empty;

        public string Model { get; init; } = string.Empty;

        public string? TrimOrVariant { get; init; }

        public int Year { get; init; }

        public decimal Price { get; init; }

        public string OriginalCurrencyCode { get; init; } = string.Empty;

        public int Mileage { get; init; }

        public string? FuelType { get; init; }

        public string? Transmission { get; init; }

        public string? BodyType { get; init; }

        public string? Location { get; init; }

        public string? ImageUrl { get; init; }

        public bool IsNew { get; init; }
    }

    private sealed class PublicListingsPageResponse
    {
        public List<PublicListingCardResponse> Items { get; init; } = [];

        public int Page { get; init; }

        public int PageSize { get; init; }

        public int TotalCount { get; init; }

        public int TotalPages { get; init; }
    }
}

public sealed class ListingsApiFactory : WebApplicationFactory<Program>
{
    private readonly string _databaseName = $"listings-api-test-{Guid.NewGuid()}";

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");

        builder.ConfigureAppConfiguration(
            (_, configurationBuilder) =>
            {
                configurationBuilder.AddInMemoryCollection(
                [
                    new KeyValuePair<string, string?>(
                        "ConnectionStrings:LacunaAuto",
                        "Host=localhost;Port=5432;Database=lacunaauto;Username=lacunaauto;Password=lacunaauto_dev_password")
                ]);
            });

        builder.ConfigureServices(
            services =>
            {
                services.RemoveAll(typeof(DbContextOptions<LacunaAutoDbContext>));
                services.AddDbContext<LacunaAutoDbContext>(
                    options =>
                    {
                        options.UseInMemoryDatabase(_databaseName);
                    });
            });
    }

    public async Task SeedAsync(IEnumerable<VehicleListing> listings, CancellationToken cancellationToken = default)
    {
        await using var scope = Services.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<LacunaAutoDbContext>();

        await dbContext.Database.EnsureDeletedAsync(cancellationToken);
        await dbContext.Database.EnsureCreatedAsync(cancellationToken);

        dbContext.Listings.AddRange(listings);
        await dbContext.SaveChangesAsync(cancellationToken);
    }
}
