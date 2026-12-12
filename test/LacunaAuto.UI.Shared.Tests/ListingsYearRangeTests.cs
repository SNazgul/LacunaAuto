using System.Net;
using System.Globalization;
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

// Verifies the /listings year-range input behavior: a valid bound is applied on blur or Enter,
// invalid input is rejected locally without issuing a listings request, and the last valid
// applied bounds (and their results) stay until the input is corrected.
public sealed class ListingsYearRangeTests : IDisposable
{
    private const string _pageResponse = """
        {
          "items": [{
            "id": 8, "make": "Tesla", "model": "Model 3", "trimOrVariant": "Long Range",
            "year": 2023, "price": 45000, "originalCurrencyCode": "USD", "mileage": 12000,
            "fuelType": "Electric", "transmission": "Automatic", "location": "Kyiv, Ukraine",
            "imageUrl": "/images/vehicles/tesla-model-3.svg", "isNew": true
          }],
          "page": 1,
          "pageSize": 8,
          "totalCount": 17,
          "totalPages": 3
        }
        """;

    private const string _yearErrorSelector = "#listings-year-range-error";

    private readonly BunitContext _context;
    private readonly List<string> _pageQueries = [];

    public ListingsYearRangeTests()
    {
        _context = new BunitContext();
        _context.Services.AddSingleton<IStringLocalizer<SharedResources>>(new PassThroughLocalizer());
        _context.Services.AddSingleton(new ListingsClient(CreateHttpClient()));
        _context.Services.AddSingleton(new ListingsBrowseState());

        // The listings page hands its responsive filter panel to JavaScript during its first render.
        // These tests verify the applied/draft year-range state, not the panel script, so only this
        // one first-render call is stubbed, and only when the component passes the panel element and
        // trigger selectors it documents. Any other JS call stays unhandled and still fails the test.
        _context.JSInterop.SetupVoid(
            "lacunaListings.setupListingsFilterPanel",
            invocation => invocation.Arguments.Count == 4
                && invocation.Arguments[0] is not null
                && invocation.Arguments[1] as string == "#listings-filter-panel"
                && invocation.Arguments[2] as string == ".filter-trigger");
        // Applying a make from the keyboard disables that combobox while the new results request runs,
        // so the page asks the host to hand the input its focus back once the answer arrives.
        _context.JSInterop.Setup<string>(
            "lacunaListings.restoreListingsControlFocus",
            invocation => invocation.Arguments.Count == 3);
    }

    public void Dispose()
    {
        _context.Dispose();
    }

    [Fact]
    public async Task YearRange_ShouldApplySingleValidBoundAndKeepPageOne()
    {
        var cut = await RenderListingsAsync();

        await ApplyYearBoundAsync(cut, "listings-year-from", "2022");

        var lastQuery = LastPageQuery();
        Assert.Contains("yearFrom=2022", lastQuery);
        Assert.DoesNotContain("yearTo=", lastQuery);
        Assert.Contains("page=1", lastQuery);
        Assert.False(HasYearRangeError(cut));
        Assert.Equal("false", GetAttributeValue(cut, "#listings-year-from", "aria-invalid"));
        Assert.Null(GetAttributeValue(cut, "#listings-year-from", "aria-describedby"));
    }

    [Fact]
    public async Task YearRange_ShouldComposeBothBoundsAndPreserveMakeAndSort()
    {
        var cut = await RenderListingsAsync();
        await SelectMakeAsync(cut, "Tesla");
        await SelectSortAsync(cut, "year-desc");

        await ApplyYearBoundAsync(cut, "listings-year-from", "2022");
        await ApplyYearBoundAsync(cut, "listings-year-to", "2024");

        var lastQuery = LastPageQuery();
        Assert.Contains("make=Tesla", lastQuery);
        Assert.Contains("sort=year-desc", lastQuery);
        Assert.Contains("yearFrom=2022", lastQuery);
        Assert.Contains("yearTo=2024", lastQuery);
        Assert.Contains("page=1", lastQuery);
    }

    [Fact]
    public async Task YearRange_ShouldApplyBoundOnEnter()
    {
        var cut = await RenderListingsAsync();
        var requestCountBefore = _pageQueries.Count;

        await cut.Find("#listings-year-to").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "2024" });
        await cut.Find("#listings-year-to").TriggerEventAsync("onkeydown", new KeyboardEventArgs { Key = "Enter" });
        await cut.WaitForStateAsync(() => _pageQueries.Count >= requestCountBefore + 1);

        Assert.Contains("yearTo=2024", LastPageQuery());
    }

    // The mileage group is a separate filter: a rejected mileage draft stays inside its own group,
    // while a valid year bound still applies on blur in exactly one request and without the rejected
    // mileage bound.
    [Fact]
    public async Task YearRange_ShouldApplyValidBoundWhileMileageDraftIsRejected()
    {
        var cut = await RenderListingsAsync();

        await cut.Find("#listings-mileage-from").TriggerEventAsync("oninput", new ChangeEventArgs { Value = "12.5" });
        await cut.Find("#listings-mileage-from").TriggerEventAsync("onblur", new FocusEventArgs());
        await WaitUntilIdleAsync(cut);
        Assert.Contains("id=\"listings-mileage-error\"", cut.Markup);
        var requestCountBeforeYear = _pageQueries.Count;

        await ApplyYearBoundAsync(cut, "listings-year-from", "2022");

        Assert.Equal(requestCountBeforeYear + 1, _pageQueries.Count);
        var lastQuery = LastPageQuery();
        Assert.Contains("yearFrom=2022", lastQuery);
        Assert.DoesNotContain("mileageFrom=", lastQuery);
        Assert.Contains("id=\"listings-mileage-error\"", cut.Markup);
        Assert.Equal("12.5", GetAttributeValue(cut, "#listings-mileage-from", "value"));
        Assert.False(HasYearRangeError(cut));
    }

    [Theory]
    [InlineData("abc")]
    [InlineData("1885")]
    [InlineData("10000")]
    [InlineData("20 23")]
    public async Task YearRange_ShouldRejectInvalidInputLocallyWithoutARequest(string invalidText)
    {
        var cut = await RenderListingsAsync();
        await ApplyYearBoundAsync(cut, "listings-year-to", "2024");
        var requestCountBeforeError = _pageQueries.Count;
        var queryBeforeError = LastPageQuery();

        await TypeYearBoundTextAsync(cut, "listings-year-from", invalidText);

        Assert.Equal(requestCountBeforeError, _pageQueries.Count);
        Assert.Equal(queryBeforeError, LastPageQuery());
        Assert.Contains("yearTo=2024", queryBeforeError);
        Assert.Equal(invalidText, GetAttributeValue(cut, "#listings-year-from", "value"));
        Assert.Equal("true", GetAttributeValue(cut, "#listings-year-from", "aria-invalid"));
        Assert.Equal("listings-year-range-error", GetAttributeValue(cut, "#listings-year-from", "aria-describedby"));
        Assert.Equal("YearRangeInvalidFormat", cut.Find(_yearErrorSelector).TextContent);
    }

    [Fact]
    public async Task YearRange_ShouldRejectInvertedBoundsWithoutARequest()
    {
        var cut = await RenderListingsAsync();
        await ApplyYearBoundAsync(cut, "listings-year-from", "2022");
        await ApplyYearBoundAsync(cut, "listings-year-to", "2024");
        var requestCountBeforeError = _pageQueries.Count;
        var queryBeforeError = LastPageQuery();

        await TypeYearBoundTextAsync(cut, "listings-year-from", "2025");

        Assert.Equal(requestCountBeforeError, _pageQueries.Count);
        Assert.Equal(queryBeforeError, LastPageQuery());
        Assert.Equal("true", GetAttributeValue(cut, "#listings-year-from", "aria-invalid"));
        Assert.Equal("true", GetAttributeValue(cut, "#listings-year-to", "aria-invalid"));
        Assert.Equal("YearRangeInverted", cut.Find(_yearErrorSelector).TextContent);
    }

    [Fact]
    public async Task YearRange_ShouldApplyCorrectedBoundsAndClearError()
    {
        var cut = await RenderListingsAsync();
        await ApplyYearBoundAsync(cut, "listings-year-to", "2024");
        await TypeYearBoundTextAsync(cut, "listings-year-from", "abc");
        Assert.True(HasYearRangeError(cut));

        await ApplyYearBoundAsync(cut, "listings-year-from", "1999");

        Assert.False(HasYearRangeError(cut));
        Assert.Equal("false", GetAttributeValue(cut, "#listings-year-from", "aria-invalid"));
        var lastQuery = LastPageQuery();
        Assert.Contains("yearFrom=1999", lastQuery);
        Assert.Contains("yearTo=2024", lastQuery);
        Assert.Contains("page=1", lastQuery);
    }

    [Fact]
    public async Task YearRange_ShouldRemoveAppliedBoundWhenInputIsCleared()
    {
        var cut = await RenderListingsAsync();
        await ApplyYearBoundAsync(cut, "listings-year-from", "2022");
        await ApplyYearBoundAsync(cut, "listings-year-to", "2024");

        await ApplyYearBoundAsync(cut, "listings-year-from", " ");

        var lastQuery = LastPageQuery();
        Assert.DoesNotContain("yearFrom=", lastQuery);
        Assert.Contains("yearTo=2024", lastQuery);

        await ApplyYearBoundAsync(cut, "listings-year-to", "");

        lastQuery = LastPageQuery();
        Assert.DoesNotContain("yearFrom=", lastQuery);
        Assert.DoesNotContain("yearTo=", lastQuery);
    }

    private async Task<IRenderedComponent<Listings>> RenderListingsAsync()
    {
        var cut = _context.Render<Listings>();
        await cut.WaitForStateAsync(() => _pageQueries.Count >= 1);
        await WaitUntilIdleAsync(cut);
        return cut;
    }

    // Types a bound and blurs it, then waits for the single listings request the valid change causes.
    private async Task ApplyYearBoundAsync(IRenderedComponent<Listings> cut, string inputId, string value)
    {
        var requestCountBefore = _pageQueries.Count;
        await TypeYearBoundTextAsync(cut, inputId, value);
        await cut.WaitForStateAsync(() => _pageQueries.Count >= requestCountBefore + 1);
        await WaitUntilIdleAsync(cut);
    }

    // Types a bound and blurs it without assuming that a request is issued.
    private async Task TypeYearBoundTextAsync(IRenderedComponent<Listings> cut, string inputId, string value)
    {
        await cut.Find($"#{inputId}").TriggerEventAsync("oninput", new ChangeEventArgs { Value = value });
        await cut.Find($"#{inputId}").TriggerEventAsync("onblur", new FocusEventArgs());
        await WaitUntilIdleAsync(cut);
    }

    private async Task SelectMakeAsync(IRenderedComponent<Listings> cut, string make)
    {
        var requestCountBefore = _pageQueries.Count;
        await cut.Find("#listings-make-filter").TriggerEventAsync("onfocus", new FocusEventArgs());
        await cut.Find("#listings-make-filter").TriggerEventAsync("oninput", new ChangeEventArgs { Value = make });
        await cut.Find("#listings-make-filter").TriggerEventAsync("onkeydown", new KeyboardEventArgs { Key = "Enter" });
        await cut.WaitForStateAsync(() => _pageQueries.Count >= requestCountBefore + 1);
        await WaitUntilIdleAsync(cut);
    }

    private async Task SelectSortAsync(IRenderedComponent<Listings> cut, string sort)
    {
        var requestCountBefore = _pageQueries.Count;
        await cut.Find("#listings-sort-filter").TriggerEventAsync("onchange", new ChangeEventArgs { Value = sort });
        await cut.WaitForStateAsync(() => _pageQueries.Count >= requestCountBefore + 1);
        await WaitUntilIdleAsync(cut);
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

    private static bool HasYearRangeError(IRenderedComponent<Listings> cut)
    {
        return cut.Markup.Contains("id=\"listings-year-range-error\"");
    }

    private static string? GetAttributeValue(IRenderedComponent<Listings> cut, string selector, string attributeName)
    {
        return cut.Find(selector).GetAttribute(attributeName);
    }

    private HttpClient CreateHttpClient()
    {
        return new HttpClient(new StubHttpMessageHandler(_pageQueries))
        {
            BaseAddress = new Uri("http://localhost:5133/")
        };
    }

    private sealed class StubHttpMessageHandler(List<string> pageQueries) : HttpMessageHandler
    {
        private readonly List<string> _pageQueries = pageQueries;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            if (uri.AbsolutePath == "/api/listings/page")
            {
                _pageQueries.Add(uri.Query);
                return Task.FromResult(JsonResponse(_pageResponse));
            }

            if (uri.AbsolutePath == "/api/listings/makes")
            {
                return Task.FromResult(JsonResponse("""["Tesla"]"""));
            }

            return Task.FromResult(JsonResponse("[]"));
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
