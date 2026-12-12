using System.Globalization;
using System.Net;
using System.Text;
using Bunit;
using LacunaAuto.UI.Shared.Resources;
using LacunaAuto.Web.Client.Pages;
using LacunaAuto.Web.Client.Services;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Localization;

namespace LacunaAuto.UI.Shared.Tests;

// The /listings URL contract as the screen actually uses it: a link restores the applied state
// before the first request, an applied change or a page change writes the URL, a draft never does,
// and the details return path comes back to the listings page the card was opened from.
public sealed class ListingsAppliedUrlTests : IDisposable
{
    private const string _baseUri = "http://localhost:5133/";

    // The sort selector's request values with and without the two price directions, which the screen
    // offers only while a source currency is applied.
    private static readonly string[] _sortOptionsWithoutPrice = ["", "year-desc", "year-asc", "mileage-asc", "mileage-desc"];
    private static readonly string[] _sortOptionsWithPrice = ["", "year-desc", "year-asc", "mileage-asc", "mileage-desc", "price-asc", "price-desc"];

    private readonly BunitContext _context;
    private readonly ListingsBrowseState _browseState = new();
    private readonly List<string> _pageQueries = [];

    public ListingsAppliedUrlTests()
    {
        _context = new BunitContext();
        _context.Services.AddSingleton<IStringLocalizer<SharedResources>>(new PassThroughLocalizer());
        _context.Services.AddSingleton(_browseState);
        _context.JSInterop.SetupVoid(
            "lacunaListings.setupListingsFilterPanel",
            invocation => invocation.Arguments.Count == 4);
        _context.JSInterop.SetupVoid(
            "lacunaListings.scrollListingCardIntoView",
            invocation => invocation.Arguments.Count == 2);
        _context.JSInterop.SetupVoid(
            "lacunaListings.focusListingsResultsAfterPaging",
            invocation => invocation.Arguments.Count == 3);
        // A chip removal or a reset hands focus back to the control that stays on screen, so the screen
        // asks the host to focus it (the control plus a fallback for the layout that hides it).
        _context.JSInterop.SetupVoid(
            "lacunaListings.focusListingsControl",
            invocation => invocation.Arguments.Count == 2);
    }

    public void Dispose()
    {
        _context.Dispose();
    }

    // A link carries the whole applied state, so the first listings request is that request and
    // every control shows the value the link named - including body type and currency/price.
    [Fact]
    public async Task Link_AppliesEveryFilterBeforeTheFirstRequestAndShowsItInEveryControl()
    {
        Setup("http://localhost:5133/listings?make=Tesla&model=Model%203&location=Kyiv%2C%20Ukraine" +
            "&q=long%20range&yearFrom=2020&yearTo=2024&mileageFrom=10000&mileageTo=40000" +
            "&fuelType=Electric&transmission=Manual&bodyType=SUV&currency=EUR&priceFrom=20000&priceTo=55000.25" +
            "&sort=mileage-asc&page=3");
        var cut = await RenderListingsAsync();

        Assert.Single(_pageQueries);
        var firstQuery = Query(_pageQueries[0]);
        Assert.Equal("Tesla", Param(firstQuery, "make"));
        Assert.Equal("Model 3", Param(firstQuery, "model"));
        Assert.Equal("Kyiv, Ukraine", Param(firstQuery, "location"));
        Assert.Equal("long range", Param(firstQuery, "q"));
        Assert.Equal("2020", Param(firstQuery, "yearFrom"));
        Assert.Equal("2024", Param(firstQuery, "yearTo"));
        Assert.Equal("10000", Param(firstQuery, "mileageFrom"));
        Assert.Equal("40000", Param(firstQuery, "mileageTo"));
        Assert.Equal("Electric", Param(firstQuery, "fuelType"));
        Assert.Equal("Manual", Param(firstQuery, "transmission"));
        Assert.Equal("SUV", Param(firstQuery, "bodyType"));
        Assert.Equal("EUR", Param(firstQuery, "currency"));
        Assert.Equal("20000", Param(firstQuery, "priceFrom"));
        Assert.Equal("55000.25", Param(firstQuery, "priceTo"));
        Assert.Equal("mileage-asc", Param(firstQuery, "sort"));
        Assert.Equal("3", Param(firstQuery, "page"));
        Assert.Equal("8", Param(firstQuery, "pageSize"));

        Assert.Equal("Tesla", Value(cut, "#listings-make-filter"));
        Assert.Equal("Model 3", Value(cut, "#listings-model-filter"));
        Assert.Equal("Kyiv, Ukraine", Value(cut, "#listings-location-filter"));
        Assert.Equal("long range", Value(cut, "#listings-search-input"));
        Assert.Equal("2020", Value(cut, "#listings-year-from"));
        Assert.Equal("2024", Value(cut, "#listings-year-to"));
        Assert.Equal("10000", Value(cut, "#listings-mileage-from"));
        Assert.Equal("40000", Value(cut, "#listings-mileage-to"));
        Assert.Equal("Electric", Value(cut, "#listings-fuel-filter"));
        Assert.Equal("Manual", Value(cut, "#listings-transmission-filter"));
        Assert.Equal("SUV", Value(cut, "#listings-body-type-filter"));
        Assert.Equal("EUR", Value(cut, "#listings-currency-filter"));
        Assert.Equal("20000", Value(cut, "#listings-price-from"));
        Assert.Equal("55000.25", Value(cut, "#listings-price-to"));
        Assert.Equal("mileage-asc", Value(cut, "#listings-sort-filter"));
        Assert.Empty(Navigations());
    }

    // The same link read back after one browse cycle produces no new history entry, because the
    // applied state and the URL already agree.
    [Fact]
    public async Task Link_ThatAlreadyMatchesTheAppliedStateRewritesNothing()
    {
        Setup("http://localhost:5133/listings?make=Tesla&page=2");
        await RenderListingsAsync();

        Assert.Empty(Navigations());
        Assert.Equal("2", Param(Query(_pageQueries[0]), "page"));
    }

    // A stale or hand-written link is reduced to the request the API can answer: an unsupported
    // value is dropped, a price without its currency is dropped, and a page the contract does not
    // accept falls back to the first page, instead of reaching the screen or the API.
    [Fact]
    public async Task Link_WithUnsupportedAndDependentValuesRequestsOneValidPageAndShowsNoneOfThem()
    {
        Setup("http://localhost:5133/listings?bodyType=Bogus&currency=&priceFrom=30000" +
            "&sort=relevance&page=0&mileageTo=12.5&make=Tesla");
        var cut = await RenderListingsAsync();

        Assert.Single(_pageQueries);
        var query = Query(_pageQueries[0]);
        Assert.Equal("Tesla", Param(query, "make"));
        Assert.False(query.ContainsKey("model"));
        Assert.False(query.ContainsKey("bodyType"));
        Assert.False(query.ContainsKey("currency"));
        Assert.False(query.ContainsKey("priceFrom"));
        Assert.False(query.ContainsKey("sort"));
        Assert.False(query.ContainsKey("mileageTo"));
        Assert.Equal("1", Param(query, "page"));

        Assert.Equal("", Value(cut, "#listings-model-filter"));
        Assert.Equal("", Value(cut, "#listings-body-type-filter"));
        Assert.Equal("", Value(cut, "#listings-currency-filter"));
        Assert.Equal("", Value(cut, "#listings-price-from"));
        Assert.Equal("", Value(cut, "#listings-sort-filter"));
        Assert.Equal("", Value(cut, "#listings-mileage-to"));
        Assert.True(cut.Find("#listings-price-from").HasAttribute("disabled"));

        // The dropped values are also removed from the link, so the address bar never keeps a
        // filter the screen is not applying. The rewrite replaces the link the visitor was given
        // instead of leaving that link behind as a separate history step.
        Assert.Equal([new NavigationWrite("/listings?make=Tesla", Replace: true)], NavigationWrites());
    }

    // A model only means something inside the make it belongs to, and the API rejects one on its
    // own, so a link that names a model with no make never reaches the API.
    [Fact]
    public async Task Link_DropsAModelThatHasNoMakeAndShowsNoModelControl()
    {
        Setup("http://localhost:5133/listings?model=Model%203");
        var cut = await RenderListingsAsync();

        Assert.Single(_pageQueries);
        Assert.False(Query(_pageQueries[0]).ContainsKey("model"));
        Assert.Empty(cut.FindAll("#listings-model-filter"));
        Assert.Equal([new NavigationWrite("/listings", Replace: true)], NavigationWrites());
    }

    // One applied filter change is one URL, and a page change adds the page: this is what a
    // refresh, a shared link, and Back/Forward all read back.
    [Fact]
    public async Task AppliedFilterAndPagination_EachWriteOneUrlWithOnlyAppliedValues()
    {
        Setup("http://localhost:5133/listings");
        var cut = await RenderListingsAsync();
        Assert.Empty(Navigations());

        await cut.Find("#listings-body-type-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "SUV" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal([new NavigationWrite("/listings?bodyType=SUV", Replace: false)], NavigationWrites());

        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "EUR" });
        await cut.Find("#listings-price-from").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "20000" });
        await cut.Find("#listings-price-from").TriggerEventAsync("onblur", new FocusEventArgs());
        await WaitUntilIdleAsync(cut);
        Assert.Equal("/listings?bodyType=SUV&currency=EUR&priceFrom=20000", Navigations()[^1]);

        cut.Find("button.pagination-button:last-of-type").Click();
        await WaitUntilIdleAsync(cut);
        Assert.Equal("/listings?bodyType=SUV&currency=EUR&priceFrom=20000&page=2", Navigations()[^1]);
        Assert.Equal("2", Param(Query(LastPageQuery()), "page"));

        // None of these four writes rewrites the entry the visitor already sits on: every one of them
        // is a step the visitor took inside the screen.
        Assert.Equal(4, NavigationWrites().Count);
        Assert.All(NavigationWrites(), write => Assert.False(write.Replace));
    }

    // The plain /listings route is a history entry the visitor really reached. The first filter applied
    // after opening it pushes its own entry instead of rewriting the plain browse in place, and so does
    // the next change after Back has returned to that plain route. Otherwise a visitor who paged three
    // times could never get back to the unfiltered listings they opened.
    [Fact]
    public async Task AppliedChangesFromThePlainRoute_PushTheirOwnEntryAndKeepThePlainRouteBehind()
    {
        Setup("http://localhost:5133/listings");
        var navigation = RecordingNavigation();
        var cut = await RenderListingsAsync();
        Assert.Empty(Navigations());

        await cut.Find("#listings-body-type-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "SUV" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal([new NavigationWrite("/listings?bodyType=SUV", Replace: false)], navigation.Writes);

        // Back returns to the plain route, which this screen wrote and therefore recognizes: it
        // re-requests that state and adds no entry of its own.
        navigation.SimulateHistoryStep("http://localhost:5133/listings");
        await cut.WaitForStateAsync(() => _pageQueries.Count >= 2);
        await WaitUntilIdleAsync(cut);
        Assert.Single(navigation.Writes);
        Assert.Equal("", Value(cut, "#listings-body-type-filter"));
        Assert.False(Query(LastPageQuery()).ContainsKey("bodyType"));

        // The next applied change is a new step as well, so the plain route is still one Back away.
        await cut.Find("#listings-body-type-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "Sedan" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal([
            new NavigationWrite("/listings?bodyType=SUV", Replace: false),
            new NavigationWrite("/listings?bodyType=Sedan", Replace: false),
        ], navigation.Writes);
    }

    // Browser Back and Forward keep this same screen instance and change only the link, so each step
    // is read as a whole applied state and re-requested - and writes no extra history entry itself.
    [Fact]
    public async Task BackAndForward_RereadTheLinkTheyRestoreAndWriteNoExtraEntry()
    {
        Setup("http://localhost:5133/listings");
        var navigation = RecordingNavigation();
        var cut = await RenderListingsAsync();

        await cut.Find("#listings-body-type-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "SUV" });
        await WaitUntilIdleAsync(cut);
        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "EUR" });
        await cut.Find("#listings-price-from").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "20000" });
        await cut.Find("#listings-price-from").TriggerEventAsync("onblur", new FocusEventArgs());
        await WaitUntilIdleAsync(cut);
        cut.Find("button.pagination-button:last-of-type").Click();
        await WaitUntilIdleAsync(cut);
        var navigationsBeforeHistory = navigation.Writes.Count;
        Assert.Equal(4, navigationsBeforeHistory);

        navigation.SimulateHistoryStep("http://localhost:5133/listings?bodyType=SUV");
        await WaitUntilIdleAsync(cut);
        var backQuery = Query(LastPageQuery());
        Assert.Equal("SUV", Param(backQuery, "bodyType"));
        Assert.Equal("1", Param(backQuery, "page"));
        Assert.False(backQuery.ContainsKey("currency"));
        Assert.Equal("SUV", Value(cut, "#listings-body-type-filter"));
        Assert.Equal("", Value(cut, "#listings-currency-filter"));
        Assert.Equal("", Value(cut, "#listings-price-from"));
        Assert.Equal(navigationsBeforeHistory, navigation.Writes.Count);

        navigation.SimulateHistoryStep("http://localhost:5133/listings?bodyType=SUV&currency=EUR&priceFrom=20000&page=2");
        await WaitUntilIdleAsync(cut);
        var forwardQuery = Query(LastPageQuery());
        Assert.Equal("2", Param(forwardQuery, "page"));
        Assert.Equal("EUR", Param(forwardQuery, "currency"));
        Assert.Equal("20000", Param(forwardQuery, "priceFrom"));
        Assert.Equal("EUR", Value(cut, "#listings-currency-filter"));
        Assert.Equal(navigationsBeforeHistory, navigation.Writes.Count);
    }

    // Typing is a draft: it changes no URL and sends no listings request until it is applied.
    [Fact]
    public async Task Drafts_NeverReachTheUrlOrTheRequest()
    {
        Setup("http://localhost:5133/listings");
        var cut = await RenderListingsAsync();
        var requestsBeforeDraft = _pageQueries.Count;

        await cut.Find("#listings-search-input").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "tes" });
        await cut.Find("#listings-make-filter").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "Tes" });
        await cut.Find("#listings-mileage-from").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "9000" });
        await cut.Find("#listings-year-from").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "1999" });
        await WaitUntilIdleAsync(cut);

        Assert.Equal(requestsBeforeDraft, _pageQueries.Count);
        Assert.Empty(Navigations());

        // A browser applies the draft through the search form's submit, which is what Enter does.
        await cut.Find("form.search-filter").SubmitAsync(EventArgs.Empty);
        await WaitUntilIdleAsync(cut);
        Assert.Equal(new NavigationWrite("/listings?q=tes", Replace: false), NavigationWrites()[^1]);
        Assert.Equal("tes", Param(Query(LastPageQuery()), "q"));
        Assert.False(Query(LastPageQuery()).ContainsKey("mileageFrom"));
        Assert.False(Query(LastPageQuery()).ContainsKey("yearFrom"));
    }

    // A page the catalog no longer has recovers once to the last valid page, and the link ends up
    // describing the page that is really on screen. The recovery rewrites the out-of-range link it
    // came from in place rather than leaving it behind as a history step.
    [Fact]
    public async Task CatalogShrink_RestoresTheLastValidPageIntoTheUrl()
    {
        Setup("http://localhost:5133/listings?make=Tesla&page=9", lastPageCount: 3);
        await RenderListingsAsync();

        Assert.Equal(2, _pageQueries.Count);
        Assert.Equal("3", Param(Query(LastPageQuery()), "page"));
        Assert.Equal([new NavigationWrite("/listings?make=Tesla&page=3", Replace: true)], NavigationWrites());
    }

    // Opening a card remembers the listings page and the card, and the details return path goes
    // back to exactly that listings page rather than the plain route.
    [Fact]
    public async Task CardClick_RemembersTheListingsPageAndDetailsReturnToIt()
    {
        Setup("http://localhost:5133/listings?bodyType=SUV&page=2");
        var cut = await RenderListingsAsync();
        Assert.Equal("listing-card-9", cut.Find(".listing-card").GetAttribute("id"));

        cut.Find(".listing-card").Click();
        var listingsNavigations = Navigations();
        Assert.Contains("/listings/9", listingsNavigations);
        Assert.Equal("/listings?bodyType=SUV&page=2", _browseState.ReturnUrl);
        Assert.Equal(9, _browseState.TakeReturnListingId("/listings?bodyType=SUV&page=2"));

        var details = _context.Render<ListingDetails>(parameters => parameters.Add(p => p.Id, 9));
        await details.WaitForElementAsync(".details-shell");

        details.Find(".details-header button.back-button").Click();
        Assert.Contains("/listings?bodyType=SUV&page=2", Navigations());
    }

    // A detail page opened directly has no remembered listings page and keeps the plain listings
    // route as its return path.
    [Fact]
    public async Task DirectDetailLink_FallsBackToThePlainListingsRoute()
    {
        Setup("http://localhost:5133/listings");
        Assert.Equal("/listings", _browseState.ReturnUrl);

        var details = _context.Render<ListingDetails>(parameters => parameters.Add(p => p.Id, 4));
        await details.WaitForElementAsync(".details-shell");
        details.Find(".details-header button.back-button").Click();

        Assert.Contains("/listings", Navigations());
    }

    // A different listings query is a new browse: it does not inherit the card position the previous
    // browse left behind.
    [Fact]
    public void BrowseState_OnlyRestoresTheCardForTheListingsPageThatRememberedIt()
    {
        _browseState.RememberListingsPosition("/listings?make=Tesla&page=2", 17);

        Assert.Equal(17, _browseState.TakeReturnListingId("/listings?make=Tesla&page=2"));
        // Consumed once, so a second visit to the same link does not scroll to a stale card.
        Assert.Null(_browseState.TakeReturnListingId("/listings?make=Tesla&page=2"));

        _browseState.RememberListingsPosition("/listings?make=Tesla&page=2", 17);
        Assert.Null(_browseState.TakeReturnListingId("/listings?make=BMW&page=2"));
        Assert.Equal("/listings", new ListingsBrowseState().ReturnUrl);
    }

    // A price ordering is offered only while a source currency is applied, exactly like the price
    // fields are, so the selector can never show a choice the screen is not allowed to request.
    [Fact]
    public async Task SortSelector_OfferPriceChoicesOnlyWhileACurrencyIsApplied()
    {
        Setup("http://localhost:5133/listings");
        var cut = await RenderListingsAsync();

        Assert.Equal(_sortOptionsWithoutPrice, SortOptionValues(cut));

        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "EUR" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal(_sortOptionsWithPrice, SortOptionValues(cut));

        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal(_sortOptionsWithoutPrice, SortOptionValues(cut));
    }

    // A link that names a price ordering together with its currency restores both: the first request
    // is that ordering, and the selector shows the choice the link named.
    [Fact]
    public async Task Link_WithCurrencyAndPriceSortRequestsThatOrderingAndShowsIt()
    {
        Setup("http://localhost:5133/listings?bodyType=SUV&currency=EUR&sort=price-desc&page=3");
        var cut = await RenderListingsAsync();

        Assert.Single(_pageQueries);
        var query = Query(_pageQueries[0]);
        Assert.Equal("SUV", Param(query, "bodyType"));
        Assert.Equal("EUR", Param(query, "currency"));
        Assert.Equal("price-desc", Param(query, "sort"));
        Assert.Equal("3", Param(query, "page"));

        Assert.Equal("EUR", Value(cut, "#listings-currency-filter"));
        Assert.Equal("price-desc", Value(cut, "#listings-sort-filter"));
        Assert.Equal(_sortOptionsWithPrice, SortOptionValues(cut));
        Assert.Empty(Navigations());
    }

    // A hand-written or stale link that asks for a price ordering with no currency never becomes the
    // request the API must reject: the ordering is dropped, the selector shows the default order, and
    // the address bar is rewritten to the state the screen really applies.
    [Theory]
    [InlineData("http://localhost:5133/listings?make=Tesla&sort=price-asc&page=2", "/listings?make=Tesla&page=2")]
    [InlineData("http://localhost:5133/listings?sort=price-desc&currency=", "/listings")]
    [InlineData("http://localhost:5133/listings?sort=price-desc&currency=EU", "/listings")]
    public async Task Link_WithPriceSortButNoUsableCurrencyDropsTheSortAndCanonicalizesTheUrl(
        string initialUrl, string expectedUrl)
    {
        Setup(initialUrl);
        var cut = await RenderListingsAsync();

        Assert.Single(_pageQueries);
        Assert.False(Query(_pageQueries[0]).ContainsKey("sort"));
        Assert.False(Query(_pageQueries[0]).ContainsKey("currency"));
        Assert.Equal("", Value(cut, "#listings-sort-filter"));
        Assert.Equal(_sortOptionsWithoutPrice, SortOptionValues(cut));
        Assert.Equal([new NavigationWrite(expectedUrl, Replace: true)], NavigationWrites());
    }

    // Choosing either price direction is one applied change: every other applied filter keeps its
    // value, the result set restarts on page 1, and the link describes both the ordering and the
    // currency it belongs to.
    [Theory]
    [InlineData("price-asc")]
    [InlineData("price-desc")]
    public async Task PriceSortChange_KeepsEveryOtherAppliedFilterAndRestartsOnPageOne(string sort)
    {
        Setup("http://localhost:5133/listings?bodyType=SUV&currency=EUR&priceFrom=20000");
        var cut = await RenderListingsAsync();

        cut.Find("button.pagination-button:last-of-type").Click();
        await WaitUntilIdleAsync(cut);
        Assert.Equal("/listings?bodyType=SUV&currency=EUR&priceFrom=20000&page=2", Navigations()[^1]);

        await cut.Find("#listings-sort-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = sort });
        await WaitUntilIdleAsync(cut);

        Assert.Equal($"/listings?bodyType=SUV&currency=EUR&priceFrom=20000&sort={sort}", Navigations()[^1]);
        var request = Query(LastPageQuery());
        Assert.Equal("SUV", Param(request, "bodyType"));
        Assert.Equal("EUR", Param(request, "currency"));
        Assert.Equal("20000", Param(request, "priceFrom"));
        Assert.Equal(sort, Param(request, "sort"));
        Assert.Equal("1", Param(request, "page"));
        Assert.Equal(sort, Value(cut, "#listings-sort-filter"));
    }

    // Clearing the currency takes the price ordering with it, because the ordering has nothing left to
    // compare inside of, and keeps every unrelated applied filter on page 1. An ordering that does not
    // compare amounts survives the same change untouched.
    [Theory]
    [InlineData("price-asc", "")]
    [InlineData("price-desc", "")]
    [InlineData("mileage-desc", "mileage-desc")]
    [InlineData("year-desc", "year-desc")]
    public async Task ClearingTheCurrencySelector_RestoresTheDefaultSortOnlyForAPriceOrdering(
        string sort, string expectedSort)
    {
        Setup($"http://localhost:5133/listings?bodyType=SUV&currency=EUR&priceFrom=20000&sort={sort}");
        var cut = await RenderListingsAsync();
        Assert.Equal(sort, Value(cut, "#listings-sort-filter"));

        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "" });
        await WaitUntilIdleAsync(cut);

        Assert.Equal(expectedSort, Value(cut, "#listings-sort-filter"));
        Assert.Equal(_sortOptionsWithoutPrice, SortOptionValues(cut));
        var request = Query(LastPageQuery());
        Assert.Equal("SUV", Param(request, "bodyType"));
        Assert.False(request.ContainsKey("currency"));
        Assert.False(request.ContainsKey("priceFrom"));
        if (expectedSort.Length == 0)
        {
            Assert.False(request.ContainsKey("sort"));
        }
        else
        {
            Assert.Equal(expectedSort, Param(request, "sort"));
        }

        Assert.Equal("1", Param(request, "page"));
        Assert.Equal(
            expectedSort.Length == 0
                ? "/listings?bodyType=SUV"
                : $"/listings?bodyType=SUV&sort={expectedSort}",
            Navigations()[^1]);
    }

    // The currency chip behaves exactly like the selector: removing the currency removes its price
    // bounds and a price ordering, and the reset button does the same while keeping a non-price
    // ordering.
    [Fact]
    public async Task RemovingTheCurrencyChip_RestoresTheDefaultSortAndKeepsUnrelatedFilters()
    {
        Setup("http://localhost:5133/listings?bodyType=SUV&currency=EUR&priceFrom=20000&sort=price-asc");
        var cut = await RenderListingsAsync();

        CurrencyChipRemove(cut).Click();
        await WaitUntilIdleAsync(cut);

        Assert.Equal("", Value(cut, "#listings-sort-filter"));
        var request = Query(LastPageQuery());
        Assert.Equal("SUV", Param(request, "bodyType"));
        Assert.False(request.ContainsKey("currency"));
        Assert.False(request.ContainsKey("priceFrom"));
        Assert.False(request.ContainsKey("sort"));
        Assert.Equal("/listings?bodyType=SUV", Navigations()[^1]);
    }

    // The reset clears every applied filter, exactly as the product document says, and keeps the
    // selected ordering - except a price ordering, which has no currency left to compare inside of and
    // so goes back to the default order.
    [Theory]
    [InlineData("price-asc", "", "/listings")]
    [InlineData("mileage-desc", "mileage-desc", "/listings?sort=mileage-desc")]
    public async Task ClearAllFilters_RestoresTheDefaultSortOnlyForAPriceOrdering(
        string sort, string expectedSort, string expectedUrl)
    {
        Setup($"http://localhost:5133/listings?bodyType=SUV&currency=EUR&priceFrom=20000&sort={sort}");
        var cut = await RenderListingsAsync();

        cut.Find(".clear-filters-button").Click();
        await WaitUntilIdleAsync(cut);

        var request = Query(LastPageQuery());
        Assert.False(request.ContainsKey("bodyType"));
        Assert.False(request.ContainsKey("currency"));
        Assert.False(request.ContainsKey("priceFrom"));
        Assert.Equal(expectedSort, Value(cut, "#listings-sort-filter"));
        if (expectedSort.Length == 0)
        {
            Assert.False(request.ContainsKey("sort"));
        }
        else
        {
            Assert.Equal(expectedSort, Param(request, "sort"));
        }

        Assert.Equal(expectedUrl, Navigations()[^1]);
    }

    // Back and Forward restore a price ordering and its currency as one state; the step back to a
    // link that has no currency restores the default order rather than re-asking for a price ordering.
    [Fact]
    public async Task BackAndForward_RestoreAPriceSortAndItsCurrencyTogether()
    {
        Setup("http://localhost:5133/listings");
        var navigation = RecordingNavigation();
        var cut = await RenderListingsAsync();

        await cut.Find("#listings-currency-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "EUR" });
        await WaitUntilIdleAsync(cut);
        await cut.Find("#listings-sort-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = "price-asc" });
        await WaitUntilIdleAsync(cut);
        Assert.Equal("/listings?currency=EUR&sort=price-asc", Navigations()[^1]);

        navigation.SimulateHistoryStep("http://localhost:5133/listings?currency=EUR");
        await WaitUntilIdleAsync(cut);
        var backQuery = Query(LastPageQuery());
        Assert.Equal("EUR", Param(backQuery, "currency"));
        Assert.False(backQuery.ContainsKey("sort"));
        // The step back still applies the currency, so the price choices stay offered - but the link
        // named no ordering, so the selector sits on the default order and no price request is made.
        Assert.Equal("", Value(cut, "#listings-sort-filter"));
        Assert.Equal(_sortOptionsWithPrice, SortOptionValues(cut));

        navigation.SimulateHistoryStep("http://localhost:5133/listings?currency=EUR&sort=price-asc");
        await WaitUntilIdleAsync(cut);
        var forwardQuery = Query(LastPageQuery());
        Assert.Equal("price-asc", Param(forwardQuery, "sort"));
        Assert.Equal("price-asc", Value(cut, "#listings-sort-filter"));
        Assert.Equal(_sortOptionsWithPrice, SortOptionValues(cut));
    }

    private void Setup(string initialUrl, int? lastPageCount = null)
    {
        var handler = new StubHttpMessageHandler(_pageQueries) { LastPageCount = lastPageCount };
        _context.Services.AddSingleton<NavigationManager>(new RecordingNavigationManager(_baseUri, initialUrl));
        _context.Services.AddSingleton(new ListingsClient(new HttpClient(handler) { BaseAddress = new Uri(_baseUri) }));
    }

    // The links the screen asked the browser to show, in order.
    private List<string> Navigations()
    {
        return [.. RecordingNavigation().Writes.Select(write => write.Url)];
    }

    // The same writes together with the history decision behind each one: replace rewrites the entry
    // the visitor is already on, push adds the entry the visitor's own action created.
    private List<NavigationWrite> NavigationWrites()
    {
        return RecordingNavigation().Writes;
    }

    private RecordingNavigationManager RecordingNavigation()
    {
        return (RecordingNavigationManager)_context.Services.GetRequiredService<NavigationManager>();
    }

    private async Task<IRenderedComponent<Listings>> RenderListingsAsync()
    {
        var cut = _context.Render<Listings>();
        await cut.WaitForStateAsync(() => _pageQueries.Count >= 1);
        await WaitUntilIdleAsync(cut);
        return cut;
    }

    private static Task WaitUntilIdleAsync(IRenderedComponent<Listings> cut)
    {
        return cut.WaitForStateAsync(() => cut.Find(".listings-page").GetAttribute("aria-busy") == "false");
    }

    private string LastPageQuery()
    {
        Assert.NotEmpty(_pageQueries);
        return _pageQueries[^1];
    }

    private static Dictionary<string, string> Query(string queryString)
    {
        // Read the request query the same way the contract writes it, so an assertion reports an
        // unset parameter as <unset> instead of failing with a missing-key error.
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        var queryIndex = queryString.IndexOf('?');
        if (queryIndex < 0)
        {
            return values;
        }

        foreach (var pair in queryString[(queryIndex + 1)..].Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var separatorIndex = pair.IndexOf('=');
            if (separatorIndex <= 0)
            {
                continue;
            }

            values[pair[..separatorIndex]] = Uri.UnescapeDataString(pair[(separatorIndex + 1)..]);
        }

        return values;
    }

    private static string Param(Dictionary<string, string> query, string name)
    {
        return query.TryGetValue(name, out var value) ? value : "<unset>";
    }

    private static string Value(IRenderedComponent<Listings> cut, string selector)
    {
        return cut.Find(selector).GetAttribute("value") ?? string.Empty;
    }

    // The sort selector's choices, read as their request values. The two price directions are the only
    // ones that come and go with the applied currency.
    private static IReadOnlyList<string> SortOptionValues(IRenderedComponent<Listings> cut)
    {
        return [.. cut.Find("#listings-sort-filter").QuerySelectorAll("option")
            .Select(option => option.GetAttribute("value") ?? string.Empty)];
    }

    // The remove control of the currency chip, so a test can take the currency out through the chip
    // row rather than through the selector.
    private static AngleSharp.Dom.IElement CurrencyChipRemove(IRenderedComponent<Listings> cut)
    {
        var chip = cut.FindAll(".filter-chip")
            .First(chip => chip.QuerySelector(".filter-chip-value")?.TextContent.Trim() == "EUR");
        var remove = chip.QuerySelector(".filter-chip-remove");
        if (remove is null)
        {
            throw new InvalidOperationException("The applied currency chip has no remove control.");
        }

        return remove;
    }

    // One URL the screen wrote, and the history decision it asked for: replace rewrites the entry the
    // visitor already sits on, push records a new step the visitor took.
    private sealed record NavigationWrite(string Url, bool Replace);

    private sealed class RecordingNavigationManager : NavigationManager
    {
        public RecordingNavigationManager(string baseUri, string initialUrl)
        {
            Initialize(baseUri, initialUrl);
        }

        public List<NavigationWrite> Writes { get; } = [];

        // Records the link exactly as the screen asked for it and whether it replaces or pushes, which
        // is exactly what a browser would do with the history entry, keeps Uri in step so the screen
        // reads back what it wrote, and raises the same location event a real navigation raises.
        protected override void NavigateToCore(string uri, NavigationOptions options)
        {
            Writes.Add(new NavigationWrite(uri, options.ReplaceHistoryEntry));
            Uri = uri.StartsWith('/') ? $"{BaseUri.TrimEnd('/')}{uri}" : uri;
            NotifyLocationChanged(options.ForceLoad);
        }

        // One browser Back or Forward step: the address bar changes and the app is told about it,
        // while the running screen - and therefore its component instance - is kept. It is not an
        // entry the app wrote, so it is deliberately not added to Writes.
        public void SimulateHistoryStep(string url)
        {
            Uri = url;
            NotifyLocationChanged(true);
        }
    }

    // Answers the paged listings route with the page it was asked for, so the screen can be asked
    // for a page beyond the catalog and the model-options route stays independent of it.
    private sealed class StubHttpMessageHandler(List<string> pageQueries) : HttpMessageHandler
    {
        private readonly List<string> _pageQueries = pageQueries;

        public int? LastPageCount { get; set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            if (uri.AbsolutePath == "/api/listings/page")
            {
                _pageQueries.Add(uri.Query);
                var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
                var page = int.TryParse(query["page"], out var parsedPage) ? parsedPage : 1;
                var pageSize = int.TryParse(query["pageSize"], out var parsedPageSize) ? parsedPageSize : 8;
                return Task.FromResult(JsonResponse(PagedJson(page, pageSize)));
            }

            if (uri.AbsolutePath == "/api/listings/makes")
            {
                return Task.FromResult(JsonResponse("""["Tesla"]"""));
            }

            if (uri.AbsolutePath == "/api/listings/models")
            {
                return Task.FromResult(JsonResponse("""["Model 3"]"""));
            }

            if (uri.AbsolutePath == "/api/listings/locations")
            {
                return Task.FromResult(JsonResponse("""["Kyiv, Ukraine"]"""));
            }

            if (uri.AbsolutePath == "/api/listings/currencies")
            {
                return Task.FromResult(JsonResponse("""["EUR","USD"]"""));
            }

            var listingId = uri.AbsolutePath.Split('/').Last();
            return Task.FromResult(JsonResponse($$"""
                {
                  "id": {{listingId}}, "make": "Tesla", "model": "Model 3", "trimOrVariant": "Long Range",
                  "year": 2023, "price": 45000, "originalCurrencyCode": "USD", "mileage": 12000,
                  "fuelType": "Electric", "transmission": "Automatic", "bodyType": "SUV",
                  "location": "Kyiv, Ukraine", "imageUrl": "/images/vehicles/tesla-model-3.svg", "isNew": true
                }
                """));
        }

        private string PagedJson(int page, int pageSize)
        {
            var totalCount = LastPageCount is null ? 40 : Math.Min(40, LastPageCount.Value * pageSize);
            var totalPages = LastPageCount ?? 5;
            var items = new List<string>();
            if (page <= totalPages)
            {
                var firstId = (page - 1) * pageSize + 1;
                for (var id = firstId; id < firstId + pageSize; id++)
                {
                    items.Add($$"""
                        {
                          "id": {{id}}, "make": "Tesla", "model": "Model 3", "trimOrVariant": "Long Range",
                          "year": 2023, "price": 45000, "originalCurrencyCode": "USD", "mileage": 12000,
                          "fuelType": "Electric", "transmission": "Automatic", "bodyType": "SUV",
                          "location": "Kyiv, Ukraine", "imageUrl": null, "isNew": false
                        }
                        """);
                }
            }

            return $$"""
                {
                  "items": [{{string.Join(",", items)}}],
                  "page": {{page}},
                  "pageSize": {{pageSize}},
                  "totalCount": {{totalCount}},
                  "totalPages": {{totalPages}}
                }
                """;
        }

        private static HttpResponseMessage JsonResponse(string json)
        {
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(json, Encoding.UTF8, "application/json")
            };
        }
    }

    private sealed class PassThroughLocalizer : IStringLocalizer<SharedResources>
    {
        public LocalizedString this[string name] => new(name, name);

        public LocalizedString this[string name, params object[] arguments] =>
            new(name, string.Format(CultureInfo.InvariantCulture, name, arguments));

        public IEnumerable<LocalizedString> GetAllStrings(bool includeParentCultures) => [];

        public IStringLocalizer WithCulture(CultureInfo culture) => this;
    }
}
