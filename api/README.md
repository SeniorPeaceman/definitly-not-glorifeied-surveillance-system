# Shared game API

Node API and MongoDB Atlas backend for the game.

## MongoDB Atlas setup

1. In Atlas, open **Database Access** and create or select the `peaceman` database user.
2. Set/reset that user's password.
3. Open **Network Access** and allow the API host. For local development, allow your IP; for Render, use the IP policy supported by your Atlas plan or temporarily allow `0.0.0.0/0` while testing.
4. In Atlas, open **Connect > Drivers** and copy the Node.js SRV URI. Replace `<db_password>` with the database-user password.

Never send or commit the real URI.

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `MONGODB_URI` to the completed Atlas URI.
3. Set `CORS_ORIGINS` to `http://localhost:8080,http://127.0.0.1:8080,https://thepeaceman.neocities.org`.
4. Run:

```sh
cd api
npm install
npm start
```

The API listens on `http://localhost:3000` by default. Open `http://localhost:3000/health` to verify it.

## Render deployment

1. Push this repository to GitHub.
2. In Render, create a **Blueprint** deployment and select this repository.
3. Render reads `render.yaml` and finds the API in `api/`.
4. Set `MONGODB_URI` in the Render environment settings. Do not put it in GitHub source or the frontend.
5. Render will give you an HTTPS API URL such as `https://your-service.onrender.com`.

## GitHub and Neocities setup

1. In GitHub, open **Settings > Secrets and variables > Actions**.
2. Add `NEOCITIES_API_KEY` as a repository secret for the existing Neocities deployment.
3. Add `GAME_API_URL` as a repository variable with the Render API URL, for example `https://your-service.onrender.com`. It is public and does not contain the MongoDB password.
4. Push to `main` or run the Neocities workflow manually.

The deployment workflow replaces `__GAME_API_URL__` in both HTML pages before uploading.

## API endpoints

- `GET /health`
- `GET /api/game`
- `PUT /api/game/rules`
- `POST /api/game/players`
- `POST /api/game/players/:id/adjust`
- `DELETE /api/game/players/expired`
- `DELETE /api/game/players/:id`
- `POST /api/game/reset`

Never commit `.env` or expose `MONGODB_URI` in browser code.
