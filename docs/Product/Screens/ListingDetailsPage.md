# Listing Details (`/listings/{id}`)

This page shows one published listing: its photos, its own amount, and its quick facts. The shared design rules remain in [UI_SPEC.md](../UI/UI_SPEC.md); this document records the implemented screen and photo contract.

## Screen behavior

- The screen loads one listing by route id and shows localized loading, error-with-retry, and not-found states. An unknown id, an unpublished id, and a route the API refuses all land on the same not-found state with a localized control back to Home; no partial listing or empty gallery is rendered for it.
- The photos occupy the top of the screen as one labelled group (`Listing photos`, roledescription `photo gallery`) built by the shared gallery component, so the details page never reaches into photo markup of its own. The group shows exactly one photo at a time on the stage and every photo of the listing as a thumbnail.
- The gallery presents the listing's own photo order: the first photo of that order is what the screen opens on, and it is the same reference the listing's card shows as its cover. A thumbnail, a previous/next control, and the keyboard all move the same selection.
- Navigation is keyboard-operable without a pointer. The stage controls are real buttons with localized accessible names (`Previous photo`, `Next photo`), and they are disabled — not hidden or merely styled — at the first and at the last photo. The thumbnails form a labeled horizontal toolbar (`Listing photo thumbnails`) with a roving tabindex, so `Tab` reaches exactly the selected photo and nothing else in the strip; `ArrowLeft`, `ArrowRight`, `Home`, and `End` move the selection inside the strip and move focus with it. The selected thumbnail carries `aria-current`, its own localized name (`Show photo n of m`), a selected border, and a visible focus outline.
- Selection is reported as state: a localized `Photo n of m` label sits on the stage with `aria-live="polite"`, so a screen reader announces the position the visitor just moved to. Each photo's alternative names what it shows rather than repeating a file name: `<make> <model> <trim>, photo n of m`.
- A listing with one photo is not offered as a gallery to navigate: no thumbnail strip and no dead-end controls appear, only the photo and its position.
- A listing with no photo at all is a stated state, not a hole. The stage keeps its size and shows a labelled image slot (`No photos for this listing`) whose accessible name and visible text are the same sentence, and the surrounding screen keeps its layout. Its catalog card keeps its placeholder.
- A photo whose request failed becomes the same kind of labelled slot over the failed position (`<make> <model> <trim>, photo n of m (unavailable)` with the visible label `Photo unavailable`), and the failed position keeps its own thumbnail marker. Every other photo, its thumbnail, and both controls keep working, so one broken reference never ends the gallery. A failed thumbnail never removes the strip.
- Older data stays visible: a listing that has no ordered photos but still carries the single reference it has always carried shows exactly that photo, and a listing that has neither shows the labelled empty state. Which of these three shapes applies is decided by the API's answer, not by the screen.
- Every visible and accessible gallery string — the group and toolbar names, the control names, the position, the thumbnail names, the photo alternatives, the unavailable label, and the empty state — is localized in English, Ukrainian, and Russian with the same placeholders, and the photo references themselves are never translated.
- The populated, selected, and fallback states are used at 390, 768, and 1440 CSS pixels: the stage keeps its box, every thumbnail is visible and inside the gallery, the chosen thumbnail is scrolled into view, and nothing adds horizontal overflow to the page. Below 420 px the thumbnails and the position label shrink; from 768 px and from 1024 px the stage gains its larger radii and the desktop details layout removes the overlap that would otherwise cover the strip.
- The listing's price stays in its own source currency, and mileage, year, fuel, transmission, and location keep their existing localized presentation. The header control returns to the listings link the card was opened from, including its applied filters and page.
- When the listing supplies a contact the screen can act on, one compact contact block appears between the description and the seller-contact controls: a localized label (`Phone`) and the number itself as a single call control whose accessible name says what it does (`Call +1 202 555 0101`). When the listing supplies no contact — or supplies a value that is not an international number — the block is absent entirely: not an empty box, not a disabled control, not a control built from arbitrary stored text. The rest of the screen, including the seller-contact controls, keeps its existing place either way.

## Photo contract

`GET /api/listings/{id}` is anonymous and answers only published listings; an unpublished id is not found.

- Each listing carries its photos as an ordered list of `{ position, url }` pairs. `position` is 1-based and unique inside the listing, and a reference is always an absolute `http(s)` URL or a site-relative path — never image content.
- The public order is the listing's own order: position first, stored row id last as the tie-breaker, so the same request answers the same sequence every time. `GET /api/listings` and `GET /api/listings/page` expose only the resulting cover as the card's `imageUrl`, and the cover is the listing's first ordered photo.
- A listing with no ordered photo keeps the single `image_url` reference it carried before photos were a list of their own, and that reference becomes its cover. A listing with neither reports no ordered photos and a null cover, and both the card and the gallery render their labelled empty state.
- Photos belong to their listing: a stored photo cannot outlive the listing it belongs to, and an unpublished listing's photos are never read by a public card, facet, page, or details response.
- The stored order survives both directions of the schema change. Applying the change carries an existing listing's own picture forward as position 1 rather than discarding it, so upgraded rows and existing callers keep the photo they already showed; rolling it back removes only the ordered table, so every pre-gallery row and reader keeps working from its own `image_url`.
- The Web host forwards the details route unchanged: the ordered references reach the browser in the order the API produced them, and an unpublished id reaches the browser as a JSON 404 rather than as a re-rendered HTML not-found page.

## Contact contract

Published listing details can include an optional `publicPhone` field. The value comes from the listing's nullable `public_phone` column. Listings without a stored phone omit the field. The catalog and its cards carry no contact data. The Details API and Web proxy return 404 for an unpublished listing.

The screen displays one localized phone section with the stored number as a selectable link. It accepts a leading `+`, a nonzero first digit, 8 to 15 ASCII digits, and the common formatting separators space, hyphen, parentheses, and dot. The `tel:` address contains just the leading `+` and digits. When a listing has no usable phone, the screen omits the contact section.

The Development seed uses fictitious numbers and preserves any existing value. The live fixture also contains published listings with a missing or unusable phone and unpublished listings with stored phones.

## Remaining scope

Photo upload, storage, delivery, and provider integration are not part of this screen; the store keeps references only. Private and chat attachments, authentication, listing editing, and provider-backed image processing are separate work. Only the photos the Development seed and the live fixture already carry exist today, so no listing has more than three photos, and no derived variant, thumbnail crop, or original-file retention is implemented.

Contact capture, editing, verification, and any seller-facing contact flow are separate work: this screen only publishes the contact a listing already owns. Today the only stored contacts are the Development seed's fictitious `+1 202 555 01xx` numbers, so no public listing carries a real subscriber's number. The seller-contact controls beside the contact block remain placeholders until private listing chat exists.
