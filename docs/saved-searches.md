# Saved property searches

Authenticated users can save their current location, budget in naira,
minimum bedrooms, and listing preference (`SALE`, `RENT`, or `SHORTLET`).
Keyword, property type, bathrooms, and sort order are retained when selected.
Filters are optional; at least one actual filter is required. A bedroom value
of 2 means 2 or more, matching the existing listing search.

## API

- `GET /api/saved-searches`: the authenticated user's searches, newest first.
- `POST /api/saved-searches`: save filters. Repeated identical criteria return
  the existing search instead of creating another row.
- `DELETE /api/saved-searches/:id`: remove an owned search. Missing or unowned
  IDs return 404. The request body never chooses the owning account.

Example POST body:

```json
{
  "location": "Lekki",
  "type": "RENT",
  "minPrice": 1000000,
  "maxPrice": 3000000,
  "minBeds": 2
}
```

Prices are validated as nonnegative safe integers and stored as PostgreSQL
BIGINT. Responses use JSON numbers. An inverted budget range is rejected.
The table has a user/filter uniqueness constraint and row-level security to
deny direct access from Supabase client roles; reads and writes use the Nest
API with its existing JWT authentication.

## Clients and deployment

The website exposes Save this search on Buy, Rent, and Search Results. Saved
searches are available from the account menu and `/saved-searches`. Opening a
saved search restores every retained filter through the search URL, including
after a page reload.

Mobile exposes Save this search on Search Results and Saved searches on the
Saved tab. Reopening restores the shared filter/location stores and keyword.

Deploy migration `20261118120000_add_saved_searches` and the backend before
the clients. Production startup runs `prisma migrate deploy`. No existing
tables or user records are modified by this migration.

This release saves and reopens searches. Automatic property alerts and price
notifications are separate features and are not enabled by saving a search.
