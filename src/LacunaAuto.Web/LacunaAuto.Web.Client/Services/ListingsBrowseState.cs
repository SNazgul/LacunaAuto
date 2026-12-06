namespace LacunaAuto.Web.Client.Services;

/// <summary>
/// The listings browsing position the details screen returns to. Opening a listing detail from the
/// results replaces a whole result page with one record, so the screen that owns the results
/// records where in those results the visitor was, and the details screen hands that position back
/// to the return path. A detail page opened directly has no remembered position and simply returns
/// to the plain listings route.
///
/// The state is deliberately in the browser session rather than in the URL: the listings URL is the
/// shared, applied-only contract, and a return position is only meaningful inside the browse that
/// produced it.
/// </summary>
public sealed class ListingsBrowseState
{
    private string? _listingsUrl;
    private int? _returnListingId;

    /// <summary>
    /// The listings URL to return to, or the plain listings route when nothing was remembered.
    /// </summary>
    public string ReturnUrl => _listingsUrl ?? "/listings";

    /// <summary>
    /// Records the exact listings page and the card the visitor opened from it.
    /// </summary>
    public void RememberListingsPosition(string listingsUrl, int listingId)
    {
        _listingsUrl = listingsUrl;
        _returnListingId = listingId;
    }

    /// <summary>
    /// Reports the listing the reopened results should bring back into view, but only while the
    /// screen reopens exactly the listings URL that was remembered: a different listings query is a
    /// new browse and carries no position to restore. The value is consumed once so a later,
    /// unrelated visit to the same listings page cannot scroll to a stale card.
    /// </summary>
    public int? TakeReturnListingId(string listingsUrl)
    {
        var returnListingId = string.Equals(_listingsUrl, listingsUrl, StringComparison.Ordinal)
            ? _returnListingId
            : null;
        _returnListingId = null;
        return returnListingId;
    }
}
