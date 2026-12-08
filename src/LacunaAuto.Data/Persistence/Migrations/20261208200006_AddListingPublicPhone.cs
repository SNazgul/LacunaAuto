using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace LacunaAuto.Data.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddListingPublicPhone : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // One nullable column beside the listing's own fields: no existing column, constraint, row, or
            // index is touched, and nothing here reads or references a user or account table.
            migrationBuilder.AddColumn<string>(
                name: "public_phone",
                table: "vehicle_listings",
                type: "character varying(32)",
                maxLength: 32,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Rolling back removes only this column; every row and every reader keeps working as before.
            migrationBuilder.DropColumn(
                name: "public_phone",
                table: "vehicle_listings");
        }
    }
}
