namespace LacunaAuto.UI.Shared.Formatting;

/// <summary>
/// A contact a screen is allowed to offer: the text to show, and the one telephone address it may turn
/// that text into. Both are produced together by <see cref="PhoneContactFormatter.TryBuild" />, so no
/// caller ever holds a display string it might be tempted to place into an href of its own.
/// </summary>
/// <param name="DisplayText">The contact as the listing wrote it, trimmed.</param>
/// <param name="TelUri">A <c>tel:</c> address built from the number's digits alone - scheme, one
/// leading <c>+</c>, and ASCII digits. Nothing else can appear in it.</param>
public sealed record ListingPhoneContact(string DisplayText, string TelUri);

/// <summary>
/// Decides whether a listing's stored contact is a usable international number, and only then produces
/// the single address it may become.
/// </summary>
/// <remarks>
/// A contact arrives as free text the listing supplied: a clean international number, one dressed with
/// spaces, dashes, brackets or dots, an empty value, a local fragment with no country code, or something
/// that is not a number at all. The screen offers a callable contact for the first two and nothing for
/// the rest, because a control that looks like a number but dials something else is worse than no
/// control. The accepted shape is this screen's own policy, stated once: a leading <c>+</c>, a country
/// code that does not start with <c>0</c>, only ASCII digits and readable separators, and 8 to 15 digits
/// in total. ITU-T E.164 sets the 15-digit ceiling; the 8-digit floor is a UI policy, not a standard.
/// </remarks>
public static class PhoneContactFormatter
{
    // E.164 caps a full international number at 15 digits; the floor is the screen's own rule for what
    // is long enough to dial with confidence once its country code is counted.
    private const int _minimumDigits = 8;
    private const int _maximumDigits = 15;

    // Longer than this was never a phone number, whatever it looks like. It also matches the width of
    // the column the listing keeps it in.
    private const int _maximumStoredLength = 32;

    public static ListingPhoneContact? TryBuild(string? storedPhone)
    {
        if (string.IsNullOrWhiteSpace(storedPhone))
        {
            return null;
        }

        var displayText = storedPhone.Trim();
        if (displayText.Length > _maximumStoredLength || displayText[0] != '+')
        {
            return null;
        }

        var digits = new char[_maximumDigits];
        var digitCount = 0;
        for (var index = 1; index < displayText.Length; index++)
        {
            var character = displayText[index];
            if (IsAsciiDigit(character))
            {
                // A country code never starts with 0, so a number that does is not an international one.
                if (digitCount == 0 && character == '0')
                {
                    return null;
                }

                if (digitCount == _maximumDigits)
                {
                    return null;
                }

                digits[digitCount++] = character;
                continue;
            }

            // The only non-digits a real number is ever written with. Anything else - a letter, a colon,
            // a slash, a quote, an escape sequence - means this is not a number, so it never reaches an
            // href at all.
            if (character is not (' ' or '-' or '(' or ')' or '.'))
            {
                return null;
            }
        }

        if (digitCount < _minimumDigits)
        {
            return null;
        }

        // The address is assembled from the scheme and the collected digits only. The separators the
        // listing used are dropped, so the href can hold nothing the digits themselves are not.
        return new ListingPhoneContact(displayText, $"tel:+{new string(digits, 0, digitCount)}");
    }

    private static bool IsAsciiDigit(char character)
    {
        return character is >= '0' and <= '9';
    }
}
