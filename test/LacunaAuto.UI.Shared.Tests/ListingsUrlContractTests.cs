using LacunaAuto.Web.Client.Services;

namespace LacunaAuto.UI.Shared.Tests;

// The /listings URL contract in isolation: which applied values travel, which drafts never do,
// and how a hand-written, stale, or half-valid link is reduced to one requestable page instead of
// a request the API would answer with a 400 ProblemDetails.
public sealed class ListingsUrlContractTests
{
    [Fact]
    public void Parse_WithoutAnyQuery_YieldsTheDefaultAppliedPage()
    {
        var query = ListingsAppliedQuery.Parse("http://localhost:5133/listings");

        Assert.Null(query.Make);
        Assert.Null(query.Model);
        Assert.Null(query.Location);
        Assert.Null(query.Keyword);
        Assert.Null(query.YearFrom);
        Assert.Null(query.YearTo);
        Assert.Null(query.MileageFrom);
        Assert.Null(query.MileageTo);
        Assert.Null(query.FuelType);
        Assert.Null(query.Transmission);
        Assert.Null(query.BodyType);
        Assert.Null(query.Currency);
        Assert.Null(query.PriceFrom);
        Assert.Null(query.PriceTo);
        Assert.Null(query.Sort);
        Assert.Equal(ListingsAppliedQuery.DefaultPage, query.Page);
        Assert.Equal("/listings", query.BuildUrl());
    }

    [Fact]
    public void Parse_ReadsEveryAppliedValueFromACombinedLink()
    {
        var query = ListingsAppliedQuery.Parse(
            "/listings?make=Tesla&model=Model%203&location=Kyiv%2C%20Ukraine&q=m%20sport" +
            "&yearFrom=2020&yearTo=2024&mileageFrom=10000&mileageTo=40000" +
            "&fuelType=Electric&transmission=Manual&bodyType=SUV" +
            "&currency=EUR&priceFrom=20000&priceTo=55000.25&sort=mileage-asc&page=3");

        Assert.Equal("Tesla", query.Make);
        Assert.Equal("Model 3", query.Model);
        Assert.Equal("Kyiv, Ukraine", query.Location);
        Assert.Equal("m sport", query.Keyword);
        Assert.Equal(2020, query.YearFrom);
        Assert.Equal(2024, query.YearTo);
        Assert.Equal(10000, query.MileageFrom);
        Assert.Equal(40000, query.MileageTo);
        Assert.Equal("Electric", query.FuelType);
        Assert.Equal("Manual", query.Transmission);
        Assert.Equal("SUV", query.BodyType);
        Assert.Equal("EUR", query.Currency);
        Assert.Equal(20000m, query.PriceFrom);
        Assert.Equal(55000.25m, query.PriceTo);
        Assert.Equal("mileage-asc", query.Sort);
        Assert.Equal(3, query.Page);
    }

    // The same applied state must always produce the same link, and the first page is left out just
    // like an unset filter, so a plain browse stays on the plain route.
    [Fact]
    public void Build_WritesOneFixedParameterOrderAndOmitsTheDefaultPage()
    {
        var query = new ListingsAppliedQuery(
            Make: "Tesla",
            Model: "Model 3",
            Location: "Kyiv, Ukraine",
            Keyword: "long range",
            YearFrom: 2020,
            YearTo: null,
            MileageFrom: null,
            MileageTo: 40000,
            FuelType: "Electric",
            Transmission: null,
            BodyType: "SUV",
            Currency: "USD",
            PriceFrom: 0m,
            PriceTo: null,
            Sort: "year-desc",
            Page: ListingsAppliedQuery.DefaultPage);

        Assert.Equal(
            "/listings?make=Tesla&model=Model%203&location=Kyiv%2C%20Ukraine&q=long%20range" +
            "&yearFrom=2020&mileageTo=40000&fuelType=Electric&bodyType=SUV" +
            "&currency=USD&priceFrom=0&sort=year-desc",
            query.BuildUrl());
    }

    [Fact]
    public void Build_KeepsAPageBeyondTheFirstOneInTheLink()
    {
        var query = ListingsAppliedQuery.Parse("/listings?make=Tesla&page=4");

        Assert.Equal(4, query.Page);
        Assert.Equal("/listings?make=Tesla&page=4", query.BuildUrl());
    }

    // A link the screen wrote must read back as the same applied state it was written from, which is
    // what makes a refresh, a shared link, and Back/Forward describe one request.
    [Fact]
    public void Parse_And_Build_RoundTripTheAppliedState()
    {
        var written = ListingsAppliedQuery.Parse(
            "/listings?make=Audi%20AG&model=Q5%20Sport&location=Lviv%2C%20Ukraine&q=5%25%5F" +
            "&yearFrom=2019&yearTo=2023&mileageFrom=0&mileageTo=2147483647&fuelType=Diesel" +
            "&transmission=Automatic&bodyType=Hatchback&currency=USD&priceFrom=1500.70&priceTo=9000" +
            "&sort=year-asc&page=2");
        var link = written.BuildUrl();
        var read = ListingsAppliedQuery.Parse(link);

        Assert.Equal(written, read);
        Assert.Equal(link, read.BuildUrl());
        Assert.Equal("5%_", read.Keyword);
        Assert.Equal("Audi AG", read.Make);
        Assert.Equal("Lviv, Ukraine", read.Location);
        Assert.Equal("1500.70", read.PriceFrom?.ToString(System.Globalization.CultureInfo.InvariantCulture));
    }

    // Draft-only and unknown parameters are not part of the contract at all.
    [Theory]
    [InlineData("/listings?searchDraft=tes")]
    [InlineData("/listings?makeQuery=Tesla")]
    [InlineData("/listings?mileageToDraft=9000")]
    [InlineData("/listings?pageSize=24")]
    [InlineData("/listings?q=")]
    [InlineData("/listings&malformed")]
    [InlineData("/listings?=5")]
    public void Parse_IgnoresDraftAndUnknownParameters(string url)
    {
        var query = ListingsAppliedQuery.Parse(url);

        Assert.Null(query.Keyword);
        Assert.Null(query.Make);
        Assert.Null(query.MileageTo);
        Assert.Equal(ListingsAppliedQuery.DefaultPage, query.Page);
        Assert.Equal("/listings", query.BuildUrl());
    }

    // A malformed or unsupported value is dropped instead of forwarded, so the screen still issues
    // the one valid request it can make and no control shows a value the API would reject.
    [Theory]
    [InlineData("bodyType=Bogus")]
    [InlineData("bodyType=3")]
    [InlineData("bodyType=SUV%20Coupe")]
    [InlineData("fuelType=DieselX")]
    [InlineData("fuelType=1")]
    [InlineData("transmission=Tiptronic")]
    [InlineData("transmission=2")]
    [InlineData("sort=relevance")]
    [InlineData("sort=")]
    [InlineData("sort=price-ascending")]
    [InlineData("page=0")]
    [InlineData("page=-3")]
    [InlineData("page=abc")]
    [InlineData("page=99999999999999999999")]
    [InlineData("yearFrom=1885")]
    [InlineData("yearTo=10000")]
    [InlineData("yearFrom=20.5")]
    [InlineData("mileageFrom=-1")]
    [InlineData("mileageTo=12.5")]
    [InlineData("currency=EU")]
    [InlineData("currency=USDD")]
    [InlineData("currency=U1D")]
    [InlineData("priceFrom=-5")]
    [InlineData("priceFrom=1.2345")]
    [InlineData("priceFrom=10000000000")]
    [InlineData("priceTo=1e3")]
    [InlineData("priceFrom=1%20000")]
    public void Parse_DropsMalformedOrUnsupportedValuesWithoutThrowing(string parameter)
    {
        var query = ListingsAppliedQuery.Parse($"/listings?{parameter}");

        Assert.Null(query.BodyType);
        Assert.Null(query.FuelType);
        Assert.Null(query.Transmission);
        Assert.Null(query.Sort);
        Assert.Null(query.YearFrom);
        Assert.Null(query.YearTo);
        Assert.Null(query.MileageFrom);
        Assert.Null(query.MileageTo);
        Assert.Null(query.Currency);
        Assert.Null(query.PriceFrom);
        Assert.Null(query.PriceTo);
        Assert.Equal(ListingsAppliedQuery.DefaultPage, query.Page);
        Assert.Equal("/listings", query.BuildUrl());
    }

    // A valid neighbour of a broken value is still applied: the link is reduced to what can be
    // requested, not discarded whole.
    [Fact]
    public void Parse_KeepsTheValidPartOfAHalfValidLink()
    {
        var query = ListingsAppliedQuery.Parse("/listings?make=Tesla&bodyType=Bogus&yearFrom=2021&page=2");

        Assert.Equal("Tesla", query.Make);
        Assert.Equal(2021, query.YearFrom);
        Assert.Null(query.YearTo);
        Assert.Null(query.BodyType);
        Assert.Equal(2, query.Page);
        Assert.Equal("/listings?make=Tesla&yearFrom=2021&page=2", query.BuildUrl());
    }

    [Fact]
    public void Parse_RequiresAMakeForAModel()
    {
        var modelOnly = ListingsAppliedQuery.Parse("/listings?model=Model%203");
        Assert.Null(modelOnly.Model);
        Assert.Equal("/listings", modelOnly.BuildUrl());

        var composed = ListingsAppliedQuery.Parse("/listings?make=Tesla&model=Model%203");
        Assert.Equal("Tesla", composed.Make);
        Assert.Equal("Model 3", composed.Model);
    }

    // An amount only means something inside the currency it was entered for, and the API rejects a
    // price bound without one, so both bounds follow the currency.
    [Fact]
    public void Parse_RequiresACurrencyForAPriceBound()
    {
        var priceOnly = ListingsAppliedQuery.Parse("/listings?priceFrom=20000&priceTo=30000");
        Assert.Null(priceOnly.PriceFrom);
        Assert.Null(priceOnly.PriceTo);
        Assert.Equal("/listings", priceOnly.BuildUrl());

        var composed = ListingsAppliedQuery.Parse("/listings?currency=EUR&priceFrom=20000");
        Assert.Equal("EUR", composed.Currency);
        Assert.Equal(20000m, composed.PriceFrom);
        Assert.Null(composed.PriceTo);
    }

    // A price ordering ranks amounts, and amounts are only comparable inside the currency they were
    // entered in, so a link that names a price ordering with no currency keeps neither the ordering
    // nor a rewritten link that promises one the screen cannot request.
    [Theory]
    [InlineData("sort=price-asc", "/listings")]
    [InlineData("sort=price-desc&currency=", "/listings")]
    [InlineData("sort=price-desc&currency=EU", "/listings")]
    [InlineData("sort=price&currency=USD", "/listings?currency=USD")]
    [InlineData("sort=price-asc&currency=usd", "/listings?currency=USD&sort=price-asc")]
    public void Parse_RequiresACurrencyForAPriceSort(string parameter, string expectedUrl)
    {
        var query = ListingsAppliedQuery.Parse($"/listings?{parameter}");

        Assert.Equal(expectedUrl, query.BuildUrl());
    }

    // A price ordering and its currency are one applied state: a link the screen wrote reads back as
    // the same request, which is what makes a refresh, a shared link, and Back/Forward agree.
    [Fact]
    public void Parse_And_Build_RoundTripAPriceSortWithItsCurrency()
    {
        var written = ListingsAppliedQuery.Parse(
            "/listings?make=Tesla&currency=UAH&priceFrom=1000000&priceTo=1520000.50&sort=price-desc&page=2");
        var link = written.BuildUrl();
        var read = ListingsAppliedQuery.Parse(link);

        Assert.Equal("UAH", written.Currency);
        Assert.Equal("price-desc", written.Sort);
        Assert.Equal("/listings?make=Tesla&currency=UAH&priceFrom=1000000&priceTo=1520000.50&sort=price-desc&page=2", link);
        Assert.Equal(written, read);
        Assert.Equal(link, read.BuildUrl());
    }

    [Theory]
    [InlineData("yearFrom=2024&yearTo=2020", "/listings")]
    [InlineData("mileageFrom=40000&mileageTo=10000", "/listings")]
    // The currency itself is a valid applied filter, so only the inverted pair drops out of the link.
    [InlineData("currency=USD&priceFrom=30000&priceTo=20000", "/listings?currency=USD")]
    public void Parse_DropsAnInvertedRange(string parameterPair, string expectedUrl)
    {
        var query = ListingsAppliedQuery.Parse($"/listings?{parameterPair}");

        Assert.Null(query.YearFrom);
        Assert.Null(query.YearTo);
        Assert.Null(query.MileageFrom);
        Assert.Null(query.MileageTo);
        Assert.Null(query.PriceFrom);
        Assert.Null(query.PriceTo);
        Assert.Equal(expectedUrl, query.BuildUrl());
    }

    // Enum filters travel by name only, and a name is written back in its canonical form so the
    // restored selector matches the option it came from.
    [Theory]
    [InlineData("bodyType=suv", "SUV")]
    [InlineData("bodyType=Pickup", "Pickup")]
    [InlineData("fuelType=DIESEL", "Diesel")]
    [InlineData("transmission=manual", "Manual")]
    public void Parse_NormalizesAnUnsupportedCaseEnumNameToTheCanonicalChoice(string parameter, string expected)
    {
        var query = ListingsAppliedQuery.Parse($"/listings?{parameter}");
        var applied = query.BodyType ?? query.FuelType ?? query.Transmission;

        Assert.Equal(expected, applied);
    }

    [Fact]
    public void Parse_UpperCasesACurrencySoTheSelectorShowsTheCatalogOption()
    {
        var query = ListingsAppliedQuery.Parse("/listings?currency=usd&priceFrom=10");

        Assert.Equal("USD", query.Currency);
        Assert.Equal("/listings?currency=USD&priceFrom=10", query.BuildUrl());
    }

    [Fact]
    public void Parse_KeepsTheUpperAndLowerNumericEdgesTheApiAccepts()
    {
        var query = ListingsAppliedQuery.Parse(
            "/listings?mileageFrom=0&mileageTo=2147483647&currency=UAH&priceFrom=0&priceTo=9999999999.99&page=2147483647");

        Assert.Equal(0, query.MileageFrom);
        Assert.Equal(2147483647, query.MileageTo);
        Assert.Equal(0m, query.PriceFrom);
        Assert.Equal(9999999999.99m, query.PriceTo);
        Assert.Equal(2147483647, query.Page);
    }

    // Applied values are written with %XX escapes, so a '+' stays an ordinary character rather than
    // silently becoming a space, and a fragment is not part of the contract.
    [Fact]
    public void Parse_KeepsPlusSignsAndIgnoresTheFragment()
    {
        var query = ListingsAppliedQuery.Parse("/listings?q=tech%2Bplus&make=Tesla#results");

        Assert.Equal("tech+plus", query.Keyword);
        Assert.Equal("Tesla", query.Make);
    }

    // A repeated name keeps its last value, exactly like the browser reads a query string, so the
    // restored state matches the link the visitor sees in the address bar.
    [Fact]
    public void Parse_KeepsTheLastValueOfARepeatedName()
    {
        var query = ListingsAppliedQuery.Parse("/listings?make=BMW&make=Tesla&page=2&page=3");

        Assert.Equal("Tesla", query.Make);
        Assert.Equal(3, query.Page);
    }

    // A broken percent escape must not throw out of the screen; the value simply becomes an ordinary
    // filter value the catalog does not match.
    [Fact]
    public void Parse_KeepsABrokenPercentEscapeAsAnOrdinaryValue()
    {
        var query = ListingsAppliedQuery.Parse("/listings?make=%zz");

        Assert.Equal("%zz", query.Make);
    }

    [Fact]
    public void Parse_AcceptsBothAbsoluteAndAppRelativeLinks()
    {
        var absolute = ListingsAppliedQuery.Parse("http://localhost:5133/listings?make=Tesla&page=2");
        var relative = ListingsAppliedQuery.Parse("/listings?make=Tesla&page=2");

        Assert.Equal(absolute, relative);
        Assert.Equal("/listings?make=Tesla&page=2", absolute.BuildUrl());
    }
}
