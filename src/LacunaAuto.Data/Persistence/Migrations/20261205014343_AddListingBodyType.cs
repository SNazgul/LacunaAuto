using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace LacunaAuto.Data.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddListingBodyType : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "body_type",
                table: "vehicle_listings",
                type: "character varying(16)",
                maxLength: 16,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "body_type",
                table: "vehicle_listings");
        }
    }
}
