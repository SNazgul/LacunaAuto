namespace LacunaAuto.Web.Client.Services;

/// <summary>
/// The listings browsing state that belongs to the app session rather than to a link.
///
/// The return position is one hand-off: opening a listing detail from the results replaces a whole
/// result page with one record, so the screen that owns the results records where in those results
/// the visitor was, and the details screen hands that position back to the return path. A detail page
/// opened directly has no remembered position and simply returns to the plain listings route.
///
/// The applied listings link and the filters entry request are the other two, and both belong to the
/// home screen's filter control, which offers no filter and filters nothing: it re-enters the applied
/// listings link this session last reached and asks the listings screen - the only screen that owns
/// the filter set - to bring its own controls forward on arrival. A session that reached no applied
/// state, or one that cleared it again, re-enters the plain listings route.
///
/// None of them travel in the URL on their own: the listings URL is the shared, applied-only contract,
/// a return position and an entry request name no applied filter, and nothing here outlives the
/// session.
/// </summary>
public sealed class ListingsBrowseState
{
    private string? _listingsUrl;
    private int? _returnListingId;
    private string? _appliedListingsUrl;
    private bool _filtersEntryRequested;

    /// <summary>
    /// The listings URL to return to, or the plain listings route when nothing was remembered.
    /// </summary>
    public string ReturnUrl => _listingsUrl ?? "/listings";

    /// <summary>
    /// The listings link the home filter control re-enters: the applied state this session last
    /// reached, or the plain listings route when it reached none or cleared it again.
    /// </summary>
    public string AppliedListingsUrl => _appliedListingsUrl ?? "/listings";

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

    /// <summary>
    /// Records the applied listings link the listings screen just wrote, unfiltered state included.
    /// </summary>
    public void RememberAppliedListingsUrl(string listingsUrl)
    {
        _appliedListingsUrl = listingsUrl;
    }

    /// <summary>
    /// Records that the next visit to the listings screen should bring its own filters forward. The
    /// request says only that: which layout that means - the full-screen panel below the desktop
    /// breakpoint or the persistent sidebar from it - is decided by the listings screen itself, and no
    /// filter value is carried here because the home screen holds none.
    /// </summary>
    public void RequestFiltersEntry()
    {
        _filtersEntryRequested = true;
    }

    /// <summary>
    /// Reports and clears the pending filters entry request. One request serves exactly one arrival at
    /// the listings screen, so a later visit through a link, a shared page, browser history, or the
    /// navigation shell reopens nothing the visitor already closed.
    /// </summary>
    public bool TakeFiltersEntry()
    {
        var filtersEntryRequested = _filtersEntryRequested;
        _filtersEntryRequested = false;
        return filtersEntryRequested;
    }
}
