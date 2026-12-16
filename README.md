# definitly not glorified surveillance system
Vibe Coded Art Project / Game thingy

## Deploy to Neocities

The GitHub Actions workflow deploys the site to Neocities on every push to
`main`. To enable it:

1. Copy the API key for your site from [Neocities settings](https://neocities.org/settings).
2. In the GitHub repository, open **Settings > Secrets and variables > Actions**.
3. Add a repository secret named `NEOCITIES_API_KEY` with that key as its value.
4. Push to `main`, or run **Deploy to Neocities** from the repository's Actions tab.

The camera and scores page is `frontend/index.html`; global rules and player
controls are in the Admin page at `frontend/settings.html`. Scores, player
timers, and settings synchronize live through Supabase across browser sessions
and devices. The camera page publishes player state; the Admin page publishes
rules and player adjustments. Camera images and video are not uploaded.
Both pages use the stylesheet in `frontend/`, and the
JavaScript modules are in `backend/`. The workflow packages those files into the
root-level layout expected by Neocities before uploading. Browser storage also
keeps a local fallback. Player numbers are assigned from tracked pose skeletons, not face
tracks. **Delete saved data** removes this app's local-storage keys and
clears the current scoreboard and camera session without writing zero scores
back. The app does not save images or face templates and does not identify
people across separate visits.

## Supabase setup

Run the SQL in `supabase/setup.sql` in the Supabase project's SQL Editor. It
creates or updates the shared `game_state` table, public read/write policies,
and Realtime publication needed by the static site. The project URL and
publishable key are configured in `backend/supabase-client.js`.

The table currently has public anonymous read/write access for this static app.
Anyone with the deployed site can change its shared game state; do not put
private data in it. Restrict access with authentication and stricter RLS if the
game should not be publicly writable.
