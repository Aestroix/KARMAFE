# K.A.R.M.A. — Voice-First Trading Journal & R-Analytics Dashboard

**K.A.R.M.A.** is a voice-controlled trading journal and analytics workspace built with **Angular** (standalone components + Signals) and an Apple-inspired **Liquid Glass** aesthetic (smoky translucent crystal surfaces, diagonal specular rims, and live voice-spotlight illumination).

Designed for zero-latency reviews across **GER40**, **US30**, and **NIFTY50**, K.A.R.M.A. uses a **single master data fetch on boot** with 0ms in-memory slicing, paired with a strict **half-duplex voice engine** and a planned **Gemini Flash** intent-routing layer.

---

## Core Architecture & Principles

* **Instruments:** `GER40` (Europe), `US30` (New York), and `NIFTY50` (India / Morning).
* **Single Master Data Cache:** Loads the entire trade history once (`demo-trades.json` + `localStorage` locally, or `GET /api/trades` via Flask/Neon) and performs all filtering, calendar grouping, and R-analytics in memory at 0ms.
* **Strict Half-Duplex Voice Engine (`VoiceService`):** Automatically mutes speech recognition while K.A.R.M.A. speaks, enforces a 320ms speaker-echo cooldown before re-arming the mic, and self-heals wedged browser `SpeechRecognition` instances.
* **Gemini Flash Role (Backend Intent Router):** Never stores data or performs math. Translates complex natural-language queries into structured JSON intents that Angular executes deterministically against the local master cache.

---

## Trading Math & Validation Rules

All analytics are normalized to **R-Multiples** so `GER40`, `US30`, and `NIFTY50` can be compared fairly:

* **Risk ($R$):** $R = |\text{Entry} - \text{Stoploss}|$
* **Signed Move ($x$):**
  * Long: $x = \text{Exit} - \text{Entry}$
  * Short: $x = \text{Entry} - \text{Exit}$
* **Effective Points (Half-Booking `1:2` Runner Rule):**
  * If `1:2` reached: $\text{Effective Points} = R + \frac{x}{2}$
  * If `1:2` not reached: $\text{Effective Points} = x$
* **Trade R-Multiple:** $R_{\text{eff}} = \frac{\text{Effective Points}}{R}$
* **Guardrails:**
  * Stoploss must be strictly below Entry for `LONG` and above Entry for `SHORT`.
  * Stoploss distance $> 200$ points triggers a voice confirmation check.
  * Explicit Exit price allows up to $10$ points of slippage leniency past Stoploss.

---

## Step-by-Step Voice Input Guide

### 0. Global Controls & Interrupts (Available Anywhere)

| Action | Voice Input / Shortcut | Behavior |
| :--- | :--- | :--- |
| **Wake Mic** | Click **Tap to Wake** (or orb) | Unlocks browser audio/mic and enters Idle listening. |
| **Stop Speaking / Interrupt** | `Space` key | Immediately cuts off TTS. In Logger, enters surgical correction mode. |
| **Close Overlay / Back** | `Esc` key or `"back"` | Closes focused day/record (Fetcher) or expanded graph (Analytics). |
| **Return to Idle** | `"go back"`, `"back to idle"`, `"exit"`, `"cancel"` | Exits the active sector cleanly and stops speech. |
| **Sleep Mic** | `"go to sleep"`, `"sleep"`, `"mic sleep"` | Turns off mic and idle check-ins until explicitly clicked. |

---

### 1. Idle Home Screen (Launching Sectors)

| Goal | Example Voice Inputs |
| :--- | :--- |
| **Start Guided Logger** | `"log"`, `"log a trade"`, `"new trade"`, `"new entry"` |
| **Open Calendar Fetcher** | `"fetch"`, `"show my trades"`, `"history"`, `"journal"` |
| **Jump Directly to a Date** | `"focus on 15th December"`, `"open December 18"`, `"show yesterday"` |
| **Open Analytics Canvas** | `"analytics"`, `"stats"`, `"performance"`, `"expectancy"`, `"profit factor"` |
| **Dismiss Idle Check-In** | `"no"`, `"nothing"`, `"not now"`, `"I'm good"` |

---

### 2. Sector 1 — Guided Trade Logger (Step-by-Step)

K.A.R.M.A. walks through each field sequentially, auto-calculates **Effective Points** and **Outcome**, and asks for final confirmation.

| Step | K.A.R.M.A. Prompt | Example Voice Inputs |
| :--- | :--- | :--- |
| **1. Date** | *"Date?"* | `"today"`, `"yesterday"`, `"day before yesterday"`, `"last Friday"`, `"15th December 2026"`, `"December 15"` *(prompts for year: `"2026"`, `"this year"`)* |
| **2. Instrument** | *"Instrument?"* | `"Germany"` / `"GER 40"` / `"DAX"`, `"America"` / `"US 30"` / `"Dow"`, `"Nifty"` / `"Nifty 50"` / `"India"` |
| **3. Direction** | *"Direction?"* | `"long"` / `"buy"` / `"bull"`, `"short"` / `"sell"` / `"bear"` |
| **4. Entry Price** | *"Entry price?"* | `"19450"`, `"43200 point 5"`, `"24680.25"`, `"double zero"` |
| **5. Stoploss** | *"Stop loss?"* | `"19400"`, `"43120"` *(if $> 200$ pts, say `"yes"` to keep or `"no"` to re-enter both Entry & SL)* |
| **6. Exit Price** | *"Exit price?"* | `"19610"`, OR say **`"SL hit"`** / **`"stopped out"`** *(auto-fills Exit = SL, 1:2 = No, calculates loss, and jumps straight to Review)* |
| **7. 1:2 Reached** | *"1 is to 2?"* | `"yes"` / `"reached"` / `"achieved"`, `"no"` / `"didn't"` / `"not reached"` |
| **8. Auto-Derived** | *(Calculated automatically)* | Computes **Effective Points** and **Outcome** (`WIN` / `LOSS`). |
| **9. Review & Commit** | *"Anything to change, or should I post it?"* | `"post it"`, `"save"`, `"confirm"`, `"yes"`, `"looks good"` |

#### Mid-Flow Logger Controls

* **Pause / Hold:** `"wait"`, `"hold on"`, `"give me a sec"` → Resume with `"ready"`, `"continue"`, or `"okay"`.
* **Edit Any Field Mid-Flow or in Review:** `"change entry to 19480"`, `"edit stop loss"`, `"fix direction to short"`.
* **Surgical Correction (`Space`):** Press `Space` → speak the replacement value directly (or `"undo"` / `"revert"` to restore the previous draft).
* **Restart Draft:** `"start over"`, `"restart"`, `"clear everything"`.

---

### 3. Sector 2 — Liquid Glass Calendar Fetcher (Mon–Fri)

Opens to the latest month containing trades and speaks only the month header (e.g., `"December 2026"`).

| Action | Example Voice Inputs |
| :--- | :--- |
| **Switch Month** | `"November"`, `"October"`, `"next month"`, `"previous month"`, `"last month"` |
| **Filter by Instrument** | `"Germany"`, `"only Nifty"`, `"America"`, `"US 30"` |
| **Filter by Direction / Outcome** | `"longs"`, `"shorts"`, `"wins"`, `"losses"`, `"1 to 2"`, `"no 1 to 2"` |
| **Limit Results** | `"last 5"`, `"latest 10"`, `"recent 3"` |
| **Combine Filters** | `"October Germany wins"`, `"November Nifty longs"` |
| **Reset Filters** | `"show all"`, `"clear filters"`, `"all instruments"`, `"reset"` |
| **Focus a Calendar Date** | `"focus on 15th December"`, `"December 18"`, `"focus on the 18th"`, `"yesterday"` *(speaks e.g. `"December 18, 3 trades"`)* |
| **Focus a Record by Serial `#`** | `"focus on record 4"`, `"record 12"`, `"open 4"`, `"first"`, `"latest"` *(while focused, a bare number like `"4"` drills directly into `#4`)* |
| **Step Next / Previous** | `"next"`, `"previous"` *(steps across active trading days in Day Focus, or across serial records in Record Focus)* |
| **Return to Calendar Grid** | `"back"`, `"go back"`, `"unfocus"`, `"overview"` |

---

### 4. Sector 3 — R-Based Analytics Canvas

Opens to the **Current Month** by default, framed by the **Daylight Arc Top** (whole-integer average trades per session for `NIFTY50`, `GER40`, `US30`), the **Dynamic Chrono-Spine Left** (newest at top, quarter-floor adaptive zoom), and **6 Liquid Glass Ratio-Gradient Tiles**.

#### A. Setting Time Ranges & Sticky Focused Periods

| Scope | Example Voice Inputs | Chrono-Spine Tier |
| :--- | :--- | :--- |
| **Sticky Custom Range** | `"between 5th October and 18th December"`, `"from October 1 to November 15"`, `"September to December"` | Auto-adapts to span |
| **Single Day / Week / Month** | `"today"`, `"December 18"`, `"this week"`, `"last week"`, `"November"`, `"next month"`, `"previous month"` | Quarter Floor (`Q4 '26`) |
| **Rolling Windows** | `"last 7 days"`, `"last 30 days"`, `"last 3 months"`, `"last 6 months"`, `"past 2 years"` | Quarter / Year / Multi-Year |
| **Quarters & Years** | `"Q4"`, `"Q2 2025"`, `"this year"`, `"last year"`, `"2025"`, `"2025 to 2026"` | 12 Months / Quarters |
| **Full History** | `"all time"`, `"overall"`, `"full history"` | Quarters / Half-Years / Years |
| **Reset Focused Period** | `"reset period"`, `"clear dates"`, `"this month"` | Returns to Current Month |

#### B. Seamless Instrument & Filter Switching

* **Switch Index (keeps focused period locked):** `"Nifty"`, `"Germany"`, `"America"` (or click any Daylight Arc dial).
* **Clear Index Only:** `"all instruments"`, `"all three"`, `"clear instrument"`.
* **Direction / Runner Filter:** `"longs"`, `"shorts"`, `"1 to 2"`, `"without 1 to 2"`, `"show all"`.

#### C. Live Metric Q&A with Tile Spotlighting

Asking any metric causes K.A.R.M.A. to speak the verified answer and illuminate the corresponding Liquid Glass tile (or Daylight Arc):

| Metric | Example Voice Inputs | Spotlighted Element |
| :--- | :--- | :--- |
| **Average Risk** | `"what was my average risk on Germany?"`, `"average risk"` | Tile 6 — *Activity & Risk* |
| **1:2 Runner Hits** | `"how many trades hit 1 to 2?"`, `"1 to 2 hit rate"` | Tile 5 — *1:2 Achieved* |
| **Win Rate / Expectancy** | `"win rate?"`, `"expectancy?"` | Tile 3 — *Win Rate* |
| **Profit Factor** | `"profit factor?"` | Tile 4 — *Profit Factor* |
| **Average Realized R:R** | `"average realized R to R?"`, `"risk to reward?"` | Tile 2 — *Avg Realized R:R* |
| **Net Captured** | `"net return?"`, `"how much did I make?"`, `"cumulative points?"` | Tile 1 — *Net Captured* |
| **Session Tempo** | `"trades per day?"`, `"average trades per session?"` | Top — *Daylight Arc Dials* |
| **Trading Activity** | `"how many trades?"`, `"trading activity?"` | Tile 6 — *Activity & Risk* |
| **Expand Equity Curve** | `"expand graph"`, `"show curve"` → `"back"` to close | Depth-of-Field Curve Modal |

---

## Project Structure (`KARMAFE`)

```text
KARMAFE/
├── public/assets/
│   └── demo-trades.json                  # 2-year / 300-trade seed dataset
└── src/app/
    ├── app.ts / app.html / app.scss      # Root shell, Space/Esc listeners, sector host
    ├── apporb/                           # 3D interactive neural orb component
    ├── core/
    │   ├── models/
    │   │   ├── agent.model.ts            # Task log & review decision models
    │   │   └── trade.model.ts            # Trade, DraftTrade, Analytics & computeTradeR()
    │   └── services/
    │       ├── voice.service.ts          # Half-duplex Web Speech + TTS watchdog
    │       └── agent-state.service.ts    # Master cache, Logger, Fetcher & Analytics state
    └── features/
        ├── logger/                       # LiveTradeFeedComponent (guided voice logger)
        ├── inspector/                    # RecordInspectorComponent (Liquid Glass calendar)
        └── analytics/                    # AnalyticsCanvasComponent (Daylight Arc + Chrono-Spine + 6 tiles)
```

---

## Local Setup

```bash
npm install
ng serve
```

Open `http://localhost:4200` in **Google Chrome** (recommended for Web Speech API & `Google UK English Male` voice), click **Tap to Wake K.A.R.M.A.**, and allow microphone access.

---

## Backend Contract (`KARMABE` — Flask + Neon PostgreSQL + Gemini Flash)

When connecting the backend, Angular swaps only the data/intent endpoints with zero UI changes:

* `GET /api/trades` — Single master fetch on boot returning all trades sorted newest-first.
* `POST /api/trades` — Persists a committed trade from Logger to Neon PostgreSQL and appends it to the local master cache.
* `POST /api/intent` — Receives `{ transcript, sector, focused_period, active_instrument }` and uses **Gemini Flash** to return a strict JSON action (e.g., `QUERY_METRIC`, `SET_FOCUSED_PERIOD`, `PATCH_DRAFT`) executed deterministically in Angular.