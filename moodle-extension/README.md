# LemanThink — EPFL Moodle Companion (Chrome Extension)

A zero-dependency Manifest V3 Chrome extension that scrapes EPFL Moodle course structures (weeks, topics, slides, exercise series, and notes), syncs them directly into **LemanThink**, and injects an inline **Ask Prof Hoo** button next to every Moodle resource.

## Files

- `manifest.json` — Manifest V3 configuration (`activeTab`, `storage`, host permissions for `moodle.epfl.ch` and local LemanThink).
- `content.js` — Moodle DOM scraper, floating **Sync Course to LemanThink** banner, inline **Ask Prof Hoo** buttons, and popup message bridge.
- `popup.html` & `popup.js` — Extension toolbar popup for inspecting the detected course, configuring Server URL / Exam Date / Access Code, and triggering a sync.
- `styles.css` — Strictly scoped `.lt-moodle-*` styles with EPFL-red (`#E60000`) accents.

## Setup (Load Unpacked in Chrome)

1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked**.
4. Select this `moodle-extension/` directory.
5. *(Optional)* Pin **LemanThink — EPFL Moodle Companion** to your Chrome toolbar for quick access to the popup.

## Testing with the Local Moodle Demo Page

1. Start the LemanThink server from the repository root:
   ```bash
   npm start
   ```
   By default, the server listens on `http://127.0.0.1:3000`.
2. Open `http://127.0.0.1:3000/moodle-demo.html` in Chrome.
3. You should immediately see:
   - The EPFL-red floating **LemanThink · Prof Hoo** banner in the bottom-right corner showing the detected course title and `N weeks · M items`.
   - An inline **Ask Prof Hoo** pill button next to each course resource.
4. Click **Sync Course to LemanThink** (either in the floating banner or in the toolbar popup):
   - The extension imports the course into LemanThink and opens the 3-pane Spatial Study Desk at `http://127.0.0.1:3000/#/c/<courseId>`.
5. Click **Ask Prof Hoo** next to any activity:
   - Reuses the session-cached `courseId` (or syncs automatically on first click) and opens `http://127.0.0.1:3000/#/c/<courseId>?ask=<encodedTitle>` directly in the Spatial Study Desk with your question pre-filled.

## Using with Live EPFL Moodle (`https://moodle.epfl.ch`)

1. Make sure your LemanThink server is running locally (default `http://127.0.0.1:3000`), or configure a custom Server URL in the extension popup.
2. Open any course page on `https://moodle.epfl.ch` (e.g., `https://moodle.epfl.ch/course/view.php?id=...`).
3. Optionally enter the course **Exam Date** (used by LemanThink's Study Plan scheduler) and **Access Code** (if your server requires `X-Access-Code`).
4. Click **Sync Course to LemanThink** or click **Ask Prof Hoo** on any lecture slide, exercise series, or course note.

> **Note:** If you already had a Moodle tab open before installing or reloading the extension, refresh that tab once so Chrome injects `content.js` and `styles.css`.

## Backend API Endpoint

The extension sends a `POST` request to:

```
POST {apiBase}/api/moodle/import
```

### Headers

- `Content-Type: application/json`
- `X-Access-Code: <accessCode>` *(included only when configured in the popup)*

### Request Body

```json
{
  "courseTitle": "CS-210 Functional Programming",
  "moodleUrl": "https://moodle.epfl.ch/course/view.php?id=12345",
  "examDate": "2026-06-22",
  "weeks": [
    {
      "weekNum": 1,
      "title": "Week 1: Higher-Order Functions",
      "topics": ["Tail recursion", "Currying"],
      "items": [
        {
          "title": "Lecture 1 Slides",
          "type": "slides",
          "url": "https://moodle.epfl.ch/mod/resource/view.php?id=101",
          "contentText": "Optional extracted description or note text (max 3000 chars)"
        }
      ]
    }
  ]
}
```

### Expected Response

```json
{
  "course": {
    "id": "course-id-here",
    "title": "CS-210 Functional Programming"
  },
  "weeksCount": 1,
  "itemsCount": 1
}
```

### Deep Links Opened by the Extension

- **After course sync:** `{apiBase}/#/c/{courseId}` (opens directly in the Spatial Study Desk)
- **On "Ask Prof Hoo" click:** `{apiBase}/#/c/{courseId}?ask={encodeURIComponent(item.title)}`

## Troubleshooting

- **"Cannot reach LemanThink at http://127.0.0.1:3000"**: Verify the local server is running (`npm start`) and check that the Server URL in the extension popup matches.
- **Popup says the Moodle page needs a reload**: Refresh the active tab after installing or updating the unpacked extension.
- **HTTP 401 / Access Code error**: Enter your server's access code in the popup's **Access Code** field (persisted in `chrome.storage.local`).
