using System.Globalization;
using System.Net;
using System.Text;
using Bunit;
using LacunaAuto.UI.Shared.Components;
using LacunaAuto.UI.Shared.Models;
using LacunaAuto.UI.Shared.Resources;
using LacunaAuto.Web.Client.Services;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Localization;
using ErrorEventArgs = Microsoft.AspNetCore.Components.Web.ErrorEventArgs;

namespace LacunaAuto.UI.Shared.Tests;

// Task 28 - the details photo gallery and the client contract that feeds it. These cases hold the
// ordered photo order on the client side, the gallery's keyboard-operable controls, its selection and
// position feedback, its meaningful alternatives, both fallback shapes (a listing that keeps only the
// older singleton reference, and a listing with no photos at all), and the fact that every visible and
// accessible gallery string comes from the shared resources in English, Ukrainian, and Russian.
public sealed class ListingGalleryTests : IDisposable
{
    private const string _detailsWithImages = """
        {
          "id": 8, "make": "Tesla", "model": "Model 3", "trimOrVariant": "Long Range",
          "year": 2023, "price": 45000, "originalCurrencyCode": "USD", "mileage": 12000,
          "fuelType": "Electric", "transmission": "Automatic", "bodyType": "Sedan",
          "location": "Kyiv, Ukraine", "imageUrl": "https://cdn.example/cover.jpg", "isNew": true,
          "images": [
            { "position": 1, "url": "https://cdn.example/cover.jpg" },
            { "position": 2, "url": "/images/vehicles/second.svg" },
            { "position": 3, "url": "https://cdn.example/third.jpg" }
          ]
        }
        """;

    // The gallery keys are read from the real resources. The neutral (English) culture is pinned so a
    // machine set to Ukrainian or Russian still sees the same expected strings.
    private static readonly string[] _galleryKeys =
    [
        "ListingPhotos", "GalleryRole", "PhotoThumbnails", "PreviousPhoto", "NextPhoto",
        "PhotoPosition", "PhotoThumbnailLabel", "PhotoAltText", "PhotoUnavailable",
        "PhotoUnavailableAlt", "NoListingPhotos"
    ];

    private readonly CultureInfo _originalUiCulture = CultureInfo.CurrentUICulture;
    private readonly BunitContext _context;

    public ListingGalleryTests()
    {
        CultureInfo.CurrentUICulture = CultureInfo.InvariantCulture;

        _context = new BunitContext();
        _context.Services.AddLocalization();

        // The gallery moves keyboard focus to the photo it selected. Real focus is verified in the
        // browser suite; here it is only stubbed so a rendered interaction is not blocked by it.
        _context.JSInterop.Mode = JSRuntimeMode.Loose;
    }

    public void Dispose()
    {
        _context.Dispose();
        CultureInfo.CurrentUICulture = _originalUiCulture;
    }

    // -----------------------------------------------------------------------------------------
    // Client contract
    // -----------------------------------------------------------------------------------------

    [Fact]
    public async Task GetListing_ShouldReadTheOrderedImagesInTheOrderTheApiSent()
    {
        using var http = CreateHttpClient(_ => JsonResponse(_detailsWithImages));
        var listing = await new ListingsClient(http)
            .GetListingAsync(8, Xunit.TestContext.Current.CancellationToken);

        Assert.NotNull(listing);
        Assert.Equal([1, 2, 3], listing.Images.Select(image => image.Position));
        Assert.Equal(
            ["https://cdn.example/cover.jpg", "/images/vehicles/second.svg", "https://cdn.example/third.jpg"],
            listing.Images.Select(image => image.Url));

        // The cover the card would show is the first ordered photo, not a second value to keep in sync.
        Assert.Equal("https://cdn.example/cover.jpg", listing.ImageUrl);
    }

    [Fact]
    public async Task GetListing_ShouldTreatAnEmptyImageListAsNoPhotos()
    {
        using var http = CreateHttpClient(_ => JsonResponse("""
            {"id": 5, "make": "Volkswagen", "model": "Tiguan", "trimOrVariant": "R-Line", "year": 2022,
             "price": 1390000, "originalCurrencyCode": "UAH", "mileage": 18000, "fuelType": "Diesel",
             "transmission": "Automatic", "location": "Kharkiv, Ukraine", "imageUrl": null,
             "isNew": false, "images": []}
            """));
        var listing = await new ListingsClient(http)
            .GetListingAsync(5, Xunit.TestContext.Current.CancellationToken);

        Assert.NotNull(listing);
        Assert.Empty(listing.Images);
        Assert.Null(listing.ImageUrl);
    }

    [Fact]
    public async Task GetListing_ShouldReadAnAbsentImageListAsNoPhotos()
    {
        // The card payload has no images property at all. A details reader must not turn that into a
        // failure, because a listing without photos is a normal published state.
        using var http = CreateHttpClient(_ => JsonResponse("""
            {"id": 9, "make": "Skoda", "model": "Fabia", "trimOrVariant": "Ambition", "year": 2020,
             "price": 12000, "originalCurrencyCode": "EUR", "mileage": 90000, "fuelType": "Petrol",
             "transmission": "Manual", "location": "Lviv, Ukraine", "imageUrl": null,
             "isNew": false}
            """));
        var listing = await new ListingsClient(http)
            .GetListingAsync(9, Xunit.TestContext.Current.CancellationToken);

        Assert.NotNull(listing);
        Assert.Empty(listing.Images);
    }

    // -----------------------------------------------------------------------------------------
    // Gallery rendering, selection, and keyboard operation
    // -----------------------------------------------------------------------------------------

    [Fact]
    public void Gallery_ShouldShowTheFirstPhotoWithMeaningfulAlternativeAndPosition()
    {
        var cut = RenderGallery();

        var photo = cut.Find("img.gallery-photo");
        Assert.Equal("https://cdn.example/cover.jpg", photo.GetAttribute("src"));
        Assert.Equal("Tesla Model 3 Long Range, photo 1 of 3", photo.GetAttribute("alt"));
        Assert.Equal("Photo 1 of 3", cut.Find("p.gallery-position").TextContent);

        // The group announces what kind of region it is and what it holds.
        var gallery = cut.Find("section.listing-gallery");
        Assert.Equal("group", gallery.GetAttribute("role"));
        Assert.Equal("Listing photos", gallery.GetAttribute("aria-label"));
        Assert.Equal("photo gallery", gallery.GetAttribute("aria-roledescription"));

        // Selection is reported as state, not only as a colour.
        Assert.Equal("polite", cut.Find("p.gallery-position").GetAttribute("aria-live"));
        var thumbs = cut.Find("div.gallery-thumbs");
        Assert.Equal("toolbar", thumbs.GetAttribute("role"));
        Assert.Equal("Listing photo thumbnails", thumbs.GetAttribute("aria-label"));

        // The controls carry their own labels rather than relying on their arrow glyph.
        Assert.Equal("Previous photo", cut.Find("button.gallery-control--previous").GetAttribute("aria-label"));
        Assert.Equal("Next photo", cut.Find("button.gallery-control--next").GetAttribute("aria-label"));
    }

    [Fact]
    public void Gallery_ShouldDisablePreviousOnlyAtTheFirstPhotoAndNextOnlyAtTheLast()
    {
        var cut = RenderGallery();

        Assert.True(cut.Find("button.gallery-control--previous").HasAttribute("disabled"));
        Assert.False(cut.Find("button.gallery-control--next").HasAttribute("disabled"));

        cut.Find("button.gallery-control--next").Click();
        Assert.False(cut.Find("button.gallery-control--previous").HasAttribute("disabled"));

        cut.Find("button.gallery-control--next").Click();
        Assert.False(cut.Find("button.gallery-control--previous").HasAttribute("disabled"));
        Assert.True(cut.Find("button.gallery-control--next").HasAttribute("disabled"));
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);
    }

    [Fact]
    public void Gallery_ShouldReportTheSelectedThumbnailFromTheFirstRender()
    {
        var cut = RenderGallery();

        // Selection is stated by every thumbnail from the first render: exactly one says it is the
        // current photo and the others say they are not, so the state never depends on an attribute
        // appearing or disappearing between renders.
        var thumbnails = cut.FindAll("button.gallery-thumb").ToList();
        Assert.Equal(3, thumbnails.Count);
        Assert.Equal(["true", "false", "false"],
            thumbnails.Select(thumbnail => thumbnail.GetAttribute("aria-current")));
        Assert.Equal(["0", "-1", "-1"], ReadThumbTabindexes(cut));
        Assert.Equal("Show photo 1 of 3", thumbnails[0].GetAttribute("aria-label"));
        Assert.True(thumbnails[0].ClassList.Contains("is-selected"));
    }

    [Fact]
    public void Gallery_ThumbnailClickShouldMoveTheMainPhotoAndTheSelectionState()
    {
        var cut = RenderGallery();
        Assert.Equal(3, cut.FindAll("button.gallery-thumb").Count);

        cut.FindAll("button.gallery-thumb")[1].Click();

        Assert.Equal("https://cdn.example/second-page.svg", cut.Find("img.gallery-photo").GetAttribute("src"));
        Assert.Equal("Tesla Model 3 Long Range, photo 2 of 3", cut.Find("img.gallery-photo").GetAttribute("alt"));
        Assert.Equal("Photo 2 of 3", cut.Find("p.gallery-position").TextContent);

        // Exactly one thumbnail reports the selection, and it carries it as state, as a roving tab stop,
        // and as styling.
        var thumbnails = cut.FindAll("button.gallery-thumb").ToList();
        Assert.Equal(["false", "true", "false"],
            thumbnails.Select(thumbnail => thumbnail.GetAttribute("aria-current")));
        Assert.Equal(["-1", "0", "-1"], ReadThumbTabindexes(cut));
        var selected = Assert.Single(thumbnails, thumbnail => thumbnail.GetAttribute("aria-current") == "true");
        Assert.True(selected.ClassList.Contains("is-selected"));
        Assert.Single(thumbnails, thumbnail => thumbnail.ClassList.Contains("is-selected"));
        Assert.Equal("Show photo 2 of 3", selected.GetAttribute("aria-label"));
    }

    [Fact]
    public async Task Gallery_ArrowKeysShouldMoveTheSelectionAndKeepOneReachableThumbnail()
    {
        var cut = RenderGallery();

        await PressKeyAsync(cut, 0, "ArrowRight");
        Assert.Equal("Photo 2 of 3", cut.Find("p.gallery-position").TextContent);

        await PressKeyAsync(cut, 1, "ArrowLeft");
        Assert.Equal("Photo 1 of 3", cut.Find("p.gallery-position").TextContent);
        Assert.True(cut.Find("button.gallery-control--previous").HasAttribute("disabled"));

        await PressKeyAsync(cut, 0, "ArrowRight");
        await PressKeyAsync(cut, 1, "ArrowRight");
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);
        Assert.True(cut.Find("button.gallery-control--next").HasAttribute("disabled"));

        // Roving tabindex: Tab reaches exactly the photo that is currently shown, so the strip is one
        // stop rather than three.
        Assert.Equal(["-1", "-1", "0"], ReadThumbTabindexes(cut));

        await PressKeyAsync(cut, 2, "Home");
        Assert.Equal("Photo 1 of 3", cut.Find("p.gallery-position").TextContent);
        Assert.Equal(["0", "-1", "-1"], ReadThumbTabindexes(cut));

        await PressKeyAsync(cut, 0, "End");
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);

        // An unrelated key must not move the photo.
        await PressKeyAsync(cut, 2, "Enter");
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);

        // Ctrl+Home and Alt+ArrowLeft belong to the browser or the visitor, not to the strip.
        await PressKeyAsync(cut, 2, "Home", ctrlKey: true);
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);
        await PressKeyAsync(cut, 2, "ArrowLeft", altKey: true);
        await PressKeyAsync(cut, 2, "ArrowRight", ctrlKey: true);
        Assert.Equal("Photo 3 of 3", cut.Find("p.gallery-position").TextContent);
        Assert.Equal(["-1", "-1", "0"], ReadThumbTabindexes(cut));
    }

    [Fact]
    public async Task Gallery_FailedPhotoShouldKeepItsLabelAndItsNavigationAvailable()
    {
        var cut = RenderGallery();

        // The currently shown photo cannot be fetched.
        await cut.Find("img.gallery-photo").TriggerEventAsync("onerror", new ErrorEventArgs());

        var fallback = cut.Find("div.gallery-fallback");
        Assert.Equal("img", fallback.GetAttribute("role"));
        Assert.Equal("Tesla Model 3 Long Range, photo 1 of 3 (unavailable)", fallback.GetAttribute("aria-label"));
        Assert.Equal("Photo unavailable", cut.Find("div.gallery-fallback span.gallery-fallback-label").TextContent);
        Assert.Empty(cut.FindAll("img.gallery-photo"));

        // Navigation stays exactly where it was, so the visitor can reach the photos that do load.
        Assert.False(cut.Find("button.gallery-control--next").HasAttribute("disabled"));
        Assert.Equal(3, cut.FindAll("button.gallery-thumb").Count);

        cut.Find("button.gallery-control--next").Click();
        Assert.Equal("Photo 2 of 3", cut.Find("p.gallery-position").TextContent);
        Assert.Equal("https://cdn.example/second-page.svg", cut.Find("img.gallery-photo").GetAttribute("src"));
    }

    [Fact]
    public async Task Gallery_FailedThumbnailShouldNotRemoveTheThumbnailStrip()
    {
        var cut = RenderGallery();

        await cut.FindAll("button.gallery-thumb img")[2].TriggerEventAsync("onerror", new ErrorEventArgs());

        Assert.Equal(3, cut.FindAll("button.gallery-thumb").Count);
        Assert.Single(cut.FindAll("span.gallery-thumb-fallback"));
        Assert.Equal("https://cdn.example/cover.jpg", cut.Find("img.gallery-photo").GetAttribute("src"));

        // The failed photo stays selectable, and its stage reports the failure instead of a broken
        // image icon.
        cut.FindAll("button.gallery-thumb")[2].Click();
        Assert.Equal("Tesla Model 3 Long Range, photo 3 of 3 (unavailable)",
            cut.Find("div.gallery-fallback").GetAttribute("aria-label"));
        Assert.False(cut.Find("button.gallery-control--previous").HasAttribute("disabled"));
        Assert.True(cut.Find("button.gallery-control--next").HasAttribute("disabled"));
    }

    [Fact]
    public async Task Gallery_AFailedReferenceIsRecognisedWhereverThatListingShowsIt()
    {
        var cut = RenderGallery();

        // The stage asked for the cover, and that is the request that failed.
        await cut.Find("img.gallery-photo").TriggerEventAsync("onerror", new ErrorEventArgs());

        // The failure belongs to the reference, not to the slot that reported it, so the same reference
        // in the strip is marked as failed as well - and nothing else is.
        Assert.Equal(3, cut.FindAll("button.gallery-thumb").Count);
        Assert.Single(cut.FindAll("span.gallery-thumb-fallback"));

        // A different reference is untouched, so the gallery keeps working.
        cut.Find("button.gallery-control--next").Click();
        Assert.Equal("https://cdn.example/second-page.svg", cut.Find("img.gallery-photo").GetAttribute("src"));
        Assert.Empty(cut.FindAll("div.gallery-fallback"));
    }

    [Fact]
    public void Gallery_ShouldUseTheOlderSingletonReferenceWhenTheListingHasNoOrderedPhotos()
    {
        var cut = _context.Render<VehicleListingGallery>(parameters => parameters
            .Add(component => component.Images, [])
            .Add(component => component.FallbackImageUrl, "/images/vehicles/legacy-singleton.svg")
            .Add(component => component.ListingLabel, "Skoda Fabia"));

        var photo = cut.Find("img.gallery-photo");
        Assert.Equal("/images/vehicles/legacy-singleton.svg", photo.GetAttribute("src"));
        Assert.Equal("Skoda Fabia, photo 1 of 1", photo.GetAttribute("alt"));

        // One photo is not a gallery to navigate: no controls are offered as disabled dead ends.
        Assert.Empty(cut.FindAll("button.gallery-control"));
        Assert.Empty(cut.FindAll("button.gallery-thumb"));
        Assert.Equal("Photo 1 of 1", cut.Find("p.gallery-position").TextContent);
    }

    [Fact]
    public void Gallery_ShouldShowALabelledEmptyStateWhenTheListingHasNoPhotosAtAll()
    {
        var cut = _context.Render<VehicleListingGallery>(parameters => parameters
            .Add(component => component.Images, [])
            .Add(component => component.ListingLabel, "Volkswagen Tiguan"));

        var fallback = cut.Find("div.gallery-fallback");
        Assert.Equal("img", fallback.GetAttribute("role"));
        Assert.Equal("No photos for this listing", fallback.GetAttribute("aria-label"));
        Assert.Equal("No photos for this listing", cut.Find("div.gallery-fallback span.gallery-fallback-label").TextContent);

        Assert.Empty(cut.FindAll("img"));
        Assert.Empty(cut.FindAll("button.gallery-control"));
        Assert.Empty(cut.FindAll("button.gallery-thumb"));
        Assert.Empty(cut.FindAll("p.gallery-position"));
    }

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("   ")]
    public void Gallery_ShouldTreatABlankStoredSingletonAsNoPhotoAtAll(string fallbackImageUrl)
    {
        // The older column accepted any string, so a stored empty or whitespace-only value is a real
        // state. It must not become an image request for a path that cannot exist.
        var cut = _context.Render<VehicleListingGallery>(parameters => parameters
            .Add(component => component.Images, [])
            .Add(component => component.FallbackImageUrl, fallbackImageUrl)
            .Add(component => component.ListingLabel, "Volkswagen Tiguan"));

        Assert.Empty(cut.FindAll("img"));
        Assert.Equal("No photos for this listing", cut.Find("div.gallery-fallback").GetAttribute("aria-label"));
    }

    // -----------------------------------------------------------------------------------------
    // Localization of the gallery strings
    // -----------------------------------------------------------------------------------------

    [Theory]
    [InlineData("en")]
    [InlineData("uk")]
    [InlineData("ru")]
    public void GalleryStrings_ShouldResolveEveryGalleryKeyInTheRequestedLanguage(string cultureName)
    {
        CultureInfo.CurrentUICulture = new CultureInfo(cultureName);
        var localizer = ResolveLocalizer();

        foreach (var key in _galleryKeys)
        {
            var value = localizer[key];
            Assert.False(value.ResourceNotFound, $"{key} has no {cultureName} resource");
            Assert.False(string.IsNullOrWhiteSpace(value.Value), $"{key} is empty in {cultureName}");
        }

        // The positional strings keep their placeholders in every language, so the gallery cannot lose
        // the count it reports to a screen reader.
        Assert.Contains("2", localizer["PhotoPosition", 2, 3].Value);
        Assert.Contains("3", localizer["PhotoPosition", 2, 3].Value);
        Assert.Contains("2", localizer["PhotoThumbnailLabel", 2, 3].Value);
        Assert.Contains("Tesla Model 3", localizer["PhotoAltText", "Tesla Model 3", 1, 3].Value);
        Assert.Contains("Tesla Model 3", localizer["PhotoUnavailableAlt", "Tesla Model 3", 1, 3].Value);
    }

    [Theory]
    [InlineData("uk")]
    [InlineData("ru")]
    public void GalleryStrings_ShouldTranslateTheGalleryKeysAwayFromTheEnglishText(string cultureName)
    {
        var localizer = ResolveLocalizer();

        CultureInfo.CurrentUICulture = CultureInfo.InvariantCulture;
        var english = _galleryKeys.ToDictionary(key => key, key => localizer[key].Value);

        CultureInfo.CurrentUICulture = new CultureInfo(cultureName);
        foreach (var key in _galleryKeys)
        {
            Assert.NotEqual(english[key], localizer[key].Value);
        }
    }

    // -----------------------------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------------------------

    private IRenderedComponent<VehicleListingGallery> RenderGallery()
    {
        return _context.Render<VehicleListingGallery>(parameters => parameters
            .Add(component => component.Images, new List<ListingImageModel>
            {
                new() { Position = 1, Url = "https://cdn.example/cover.jpg" },
                new() { Position = 2, Url = "https://cdn.example/second-page.svg" },
                new() { Position = 3, Url = "https://cdn.example/third.jpg" }
            })
            .Add(component => component.ListingLabel, "Tesla Model 3 Long Range"));
    }

    private IStringLocalizer<SharedResources> ResolveLocalizer()
        => _context.Services.GetRequiredService<IStringLocalizer<SharedResources>>();

    private static async Task PressKeyAsync(
        IRenderedComponent<VehicleListingGallery> cut,
        int thumbIndex,
        string key,
        bool ctrlKey = false,
        bool altKey = false)
    {
        await cut.FindAll("button.gallery-thumb")[thumbIndex]
            .TriggerEventAsync("onkeydown", new KeyboardEventArgs { Key = key, CtrlKey = ctrlKey, AltKey = altKey });
    }

    private static List<string?> ReadThumbTabindexes(IRenderedComponent<VehicleListingGallery> cut)
        => cut.FindAll("button.gallery-thumb").Select(thumbnail => thumbnail.GetAttribute("tabindex")).ToList();

    private static HttpClient CreateHttpClient(Func<HttpRequestMessage, HttpResponseMessage> responder)
    {
        return new HttpClient(new StubHandler(responder)) { BaseAddress = new Uri("http://127.0.0.1:5133/") };
    }

    private static HttpResponseMessage JsonResponse(string body)
    {
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json")
        };
    }

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, HttpResponseMessage> _responder = responder;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return Task.FromResult(_responder(request));
        }
    }
}
