namespace LacunaAuto.Api.Contracts.Listings;

/// <summary>
/// One photo of a published listing, in that listing's own photo order.
/// </summary>
public sealed class PublicListingImageDto
{
    /// <summary>
    /// One-based place in the listing's photo order. The smallest position is the cover.
    /// </summary>
    public required int Position { get; init; }

    /// <summary>
    /// Reference to the stored file: an absolute HTTP(S) URL or a site-relative path.
    /// </summary>
    public required string Url { get; init; }
}
