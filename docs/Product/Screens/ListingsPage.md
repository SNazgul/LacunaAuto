# Listings Page (`/listings`)

This page lets visitors narrow and page through published vehicle listings. The shared design rules remain in [UI_SPEC.md](../UI/UI_SPEC.md); this document records the implemented screen and query contract.

## Screen behavior

- The header shows the localized filtered result count, loading label, or error label. The sort selector supports default ID order, newest model year, and oldest model year, with ID ascending as the tie-breaker.
- Make, model, and location are searchable comboboxes. Typing narrows suggestions without requesting listings. Selecting a make loads its models and clears any selected model. Make/model and location options describe the published catalog independently of the current filters. The location selector uses the full location text after trimming surrounding whitespace, with a localized All option to clear it; location names themselves are not translated. Loading, no locations, and option-request failure have localized states, and retry reloads only location options.
- The keyword search field accepts free text for make, model, trim/variant, or location. Typing changes only its draft and never requests listings; the Search button or Enter explicitly applies the trimmed query. Submitting a blank draft removes an applied query. Applying or clearing a query restarts on page 1 and preserves other filters and sort.
- The model-year group has optional inclusive From/To fields. A valid bound applies on blur or Enter. An empty field removes that bound. Invalid input shows a localized error beside the fields and leaves the last applied results in place without sending a request.
- The mileage group has optional inclusive From/To kilometer fields. A valid draft applies on blur or Enter and normalizes to an integer. Escape restores the applied values. Invalid drafts show a localized accessible error and preserve the last applied results without sending a request.
- Fuel type and transmission are localized selectors; the unset option removes only that filter. Selecting either keeps all other applied filters.
- Applied filters appear as removable chips between the mileage row and the results: the applied keyword query, make, model, location, each applied model-year bound, each applied mileage bound, fuel type, and transmission. A typed but unapplied search, combobox, or range draft never creates a chip, and the sort selection is never a chip. Each chip shows a localized kind label with the applied value — keyword text and make, model, and location values stay untranslated — plus a semantic remove button with a localized accessible name and keyboard support.
- Removing one chip clears only that filter, keeps every other applied filter and the current sort, brings its own control or range field back in line with the applied state, and restarts the result set on page 1. Removing the keyword chip also clears its draft. Removing the make chip also clears the selected model, its draft, and its options; removing the model chip leaves the make applied. A localized `Clear filters` action removes every applied filter, including the keyword query, at once, keeps the sort, clears all controls and drafts, cancels any pending model-options request, and restarts on page 1. The chip row is absent while no filter is applied.
- Every filter or sort change resets the page to 1 and preserves the other filters and sort. The page size is 8. Previous/Next controls show the filtered page count. A page made invalid by catalog shrink recovers once to the last valid page. Retry preserves the applied filters and page.
- Loading, empty, and error states are localized in English, Ukrainian, and Russian. The controls stay inside the viewport at 390 and 1440 pixels.

## Public query contract

`GET /api/listings/page` is anonymous and returns published listings only.

| Parameter | Behavior |
| --- | --- |
| `make` | Exact case-insensitive match; absent or blank means unset. |
| `model` | Exact case-insensitive match; requires a nonblank `make`. |
| `location` | Optional exact case-insensitive match against the full location text after trimming surrounding whitespace from both the request and stored value; absent or blank means unset. SQL wildcard characters are literal. Null/blank stored locations do not match a selection. Unknown locations return an empty 200 page. |
| `q` | Optional full trimmed query matched as a case-insensitive literal substring in Make, Model, TrimOrVariant, or Location. Absent or blank means unset; `%`, `_`, and `\` are ordinary characters. Unpublished listings never match. |
| `yearFrom`, `yearTo` | Optional inclusive integer model years from 1886 through 9999. |
| `mileageFrom`, `mileageTo` | Optional inclusive whole kilometers from 0 through 2147483647. |
| `fuelType`, `transmission` | Optional case-insensitive enum names; absent or blank means unset. |
| `sort` | `year-desc` or `year-asc`; absent, blank, or unsupported uses ID ascending. |
| `page`, `pageSize` | One-based page defaults to 1; size defaults to 8 and cannot exceed 24. |

All predicates are applied before count and paging. Sorting follows filtering and uses ID ascending to break equal-year ties. A page beyond the last page returns 200 with empty items and the filtered totals.

Malformed or inverted year bounds, unsupported fuel/transmission values, and model without make return `400 application/problem+json` with a `traceId` and the title `Invalid listings filters.` Malformed, negative, overflowing, or inverted mileage bounds return the same status and content type with the title `Invalid mileage range parameters.` Malformed pagination retains its separate problem title. The Web proxy forwards each nonblank parameter, including invalid values, and passes the API's 400 ProblemDetails through unchanged. API outages retain the existing 502 response.

Home (`GET /api/listings`) and details (`GET /api/listings/{id}`) do not use these page filters. `GET /api/listings/makes`, `GET /api/listings/models`, and `GET /api/listings/locations` remain independent of the current page filters. The locations endpoint returns deterministic, trimmed, case-insensitively deduplicated nonblank names from published listings only.

## Remaining scope

Price, body type, and the full-screen filter panel are not implemented on this screen. Mileage-based sorting and filtering on Home or Details are also not implemented.
