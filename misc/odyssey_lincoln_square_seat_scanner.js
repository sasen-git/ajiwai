/*
 * The Odyssey seat scanner for AMC Lincoln Square 13
 *
 * How to run:
 * 1. Open https://www.amctheatres.com/ in your normal desktop browser.
 * 2. Open Developer Tools (F12) and select Console.
 * 3. Copy this entire file, paste it into the Console, and press Enter.
 *
 * The scanner is read-only. It does not select, hold, reserve, or buy seats.
 * It checks the next 30 days, lists evening shows first, and reports adjacent
 * seat blocks before isolated single seats. A results panel appears on the page.
 *
 * AMC's public web GraphQL fields and same-origin request pattern were informed
 * by AMC's developer documentation and the MIT-licensed amc-good-seats project:
 * https://developers.amctheatres.com/ApiReference/seating-api-v3
 * https://github.com/NameFILIP/amc-good-seats
 */

(async () => {
  "use strict";

  const CONFIG = {
    movieName: "The Odyssey",
    theatreSlug: "amc-lincoln-square-13",
    theatreName: "AMC Lincoln Square 13",
    days: 30,
    eveningHour: 18,
    requestDelayMs: 450,
    graphUrl: "https://graph.amctheatres.com/",
    amcUrl: "https://www.amctheatres.com",
  };

  if (!location.hostname.endsWith("amctheatres.com")) {
    alert("Open amctheatres.com first, then run this scanner in that page's Console.");
    return;
  }

  const INVALID_SEAT_TYPES = new Set([
    "NotASeat",
    "Companion",
    "Wheelchair",
    "Space",
  ]);

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function makePanel() {
    document.getElementById("odyssey-seat-scanner")?.remove();

    const panel = document.createElement("section");
    panel.id = "odyssey-seat-scanner";
    panel.style.cssText = [
      "position:fixed",
      "inset:20px",
      "z-index:2147483647",
      "background:#fff",
      "color:#171717",
      "border:2px solid #c41230",
      "border-radius:12px",
      "box-shadow:0 16px 48px rgba(0,0,0,.35)",
      "font:14px/1.4 Arial,sans-serif",
      "overflow:auto",
      "padding:18px",
    ].join(";");

    panel.innerHTML = `
      <div style="display:flex;align-items:start;justify-content:space-between;gap:16px">
        <div>
          <h2 style="margin:0 0 4px;font-size:22px">The Odyssey — Lincoln Square seat scan</h2>
          <div id="odyssey-scan-status" style="color:#555">Starting…</div>
        </div>
        <button id="odyssey-scan-close" style="border:0;background:#eee;border-radius:6px;padding:8px 12px;cursor:pointer">Close</button>
      </div>
      <div id="odyssey-scan-results" style="margin-top:16px"></div>
    `;

    document.body.appendChild(panel);
    panel.querySelector("#odyssey-scan-close").onclick = () => panel.remove();
    return panel;
  }

  const panel = makePanel();
  const statusNode = panel.querySelector("#odyssey-scan-status");
  const resultsNode = panel.querySelector("#odyssey-scan-results");

  function setStatus(message) {
    statusNode.textContent = message;
    console.log(`[Odyssey seat scan] ${message}`);
  }

  async function graphql(query) {
    const response = await fetch(CONFIG.graphUrl, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query }),
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 240);
      throw new Error(`AMC GraphQL returned HTTP ${response.status}: ${detail}`);
    }

    const payload = await response.json();
    if (payload.errors?.length) {
      throw new Error(`AMC GraphQL error: ${JSON.stringify(payload.errors).slice(0, 400)}`);
    }
    return payload.data;
  }

  function getSessionCookie() {
    return document.cookie.match(/(?:^|;\s*)session=([^;]+)/)?.[1] ?? null;
  }

  function setSessionCookie(encodedValue) {
    document.cookie = `session=${encodedValue}; path=/; domain=.amctheatres.com; max-age=86400; SameSite=Lax`;
  }

  function daysSinceEpoch(date) {
    return Math.floor(
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000,
    );
  }

  function patchSessionDate(yyyyMMdd) {
    const original = getSessionCookie();
    if (!original) return false;

    try {
      let raw = decodeURIComponent(original);
      raw += "=".repeat((4 - (raw.length % 4)) % 4);
      const session = JSON.parse(atob(raw));
      const [year, month, day] = yyyyMMdd.split("-").map(Number);
      const target = new Date(year, month - 1, day);
      session.nowInDays = daysSinceEpoch(target);
      session.lastViewedDate = `${yyyyMMdd}T12:00:00.000Z`;
      const next = encodeURIComponent(
        btoa(JSON.stringify(session)).replace(/=+$/, ""),
      );
      setSessionCookie(next);
      return true;
    } catch (error) {
      console.warn("Could not adjust AMC's session date:", error);
      return false;
    }
  }

  function buildShowtimesQuery() {
    return `{
      viewer {
        theatre(slug: ${JSON.stringify(CONFIG.theatreSlug)}) {
          name
          theatreId
          slug
          formats {
            items {
              attributes { name code }
              groups(first: 100) {
                edges {
                  node {
                    showtimes(first: 200) {
                      edges {
                        node {
                          showtimeId
                          showDateTimeUtc
                          status
                          auditorium
                          isReservedSeating
                          movie { name slug movieId }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }`;
  }

  function buildSeatsQuery(showtimeId) {
    return `{
      viewer {
        showtime(id: ${Number(showtimeId)}) {
          showtimeId
          status
          seatingLayout {
            rows
            columns
            seats {
              name
              row
              column
              available
              seatStatus
              type
              shouldDisplay
            }
          }
        }
      }
    }`;
  }

  function businessDateFromUtc(utcString) {
    const date = new Date(utcString);
    if (Number.isNaN(date.getTime())) return null;
    const shifted = new Date(
      date.getTime() - (date.getUTCHours() < 4 ? 86400000 : 0),
    );
    return [
      shifted.getUTCFullYear(),
      String(shifted.getUTCMonth() + 1).padStart(2, "0"),
      String(shifted.getUTCDate()).padStart(2, "0"),
    ].join("-");
  }

  function localDateParts(utcString) {
    const date = new Date(utcString);
    return {
      date,
      hour: date.getHours(),
      dateLabel: date.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
      timeLabel: date.toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }),
    };
  }

  function generateDates() {
    return Array.from({ length: CONFIG.days }, (_, offset) => {
      const date = new Date();
      date.setHours(12, 0, 0, 0);
      date.setDate(date.getDate() + offset);
      return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");
    });
  }

  function getSeatRow(seat) {
    const match = String(seat.name ?? "").match(/^([A-Za-z]+)/);
    if (match) return match[1].toUpperCase();
    if (Number.isFinite(seat.row)) {
      return String.fromCharCode(64 + Math.max(1, seat.row));
    }
    return "?";
  }

  function getSeatColumn(seat) {
    if (Number.isFinite(seat.column)) return seat.column;
    const match = String(seat.name ?? "").match(/(\d+)$/);
    return match ? Number(match[1]) : Number.NaN;
  }

  function analyseSeats(seats) {
    const validSeats = seats.filter(
      (seat) =>
        seat.shouldDisplay !== false &&
        !INVALID_SEAT_TYPES.has(seat.type) &&
        seat.name &&
        Number.isFinite(getSeatColumn(seat)),
    );
    const available = validSeats.filter((seat) => seat.available);

    const byRow = new Map();
    for (const seat of available) {
      const row = getSeatRow(seat);
      if (!byRow.has(row)) byRow.set(row, []);
      byRow.get(row).push(seat);
    }

    const adjacentBlocks = [];
    const isolatedSingles = [];

    for (const [row, rowSeats] of [...byRow.entries()].sort()) {
      rowSeats.sort((a, b) => getSeatColumn(a) - getSeatColumn(b));
      let block = [];

      const finishBlock = () => {
        if (block.length >= 2) {
          adjacentBlocks.push({ row, seats: [...block] });
        } else if (block.length === 1) {
          isolatedSingles.push(block[0]);
        }
        block = [];
      };

      for (const seat of rowSeats) {
        if (
          block.length === 0 ||
          getSeatColumn(seat) === getSeatColumn(block.at(-1)) + 1
        ) {
          block.push(seat);
        } else {
          finishBlock();
          block.push(seat);
        }
      }
      finishBlock();
    }

    const allRows = [...new Set(validSeats.map(getSeatRow))].sort();
    const rowScore = (row) => {
      const index = allRows.indexOf(row);
      const target = Math.max(0, (allRows.length - 1) * 0.62);
      return Math.abs(index - target);
    };

    const columnCenter = validSeats.length
      ? (Math.min(...validSeats.map(getSeatColumn)) +
          Math.max(...validSeats.map(getSeatColumn))) /
        2
      : 0;

    adjacentBlocks.sort((a, b) => {
      const aMiddle =
        (getSeatColumn(a.seats[0]) + getSeatColumn(a.seats.at(-1))) / 2;
      const bMiddle =
        (getSeatColumn(b.seats[0]) + getSeatColumn(b.seats.at(-1))) / 2;
      return (
        rowScore(a.row) - rowScore(b.row) ||
        Math.abs(aMiddle - columnCenter) - Math.abs(bMiddle - columnCenter) ||
        b.seats.length - a.seats.length
      );
    });

    isolatedSingles.sort((a, b) => {
      return (
        rowScore(getSeatRow(a)) - rowScore(getSeatRow(b)) ||
        Math.abs(getSeatColumn(a) - columnCenter) -
          Math.abs(getSeatColumn(b) - columnCenter)
      );
    });

    const blockLabels = adjacentBlocks.map(({ row, seats: block }) => {
      const first = block[0].name;
      const last = block.at(-1).name;
      return `${first}–${last} (${block.length})`;
    });

    return {
      totalAvailable: available.length,
      adjacentBlocks: blockLabels,
      singles: isolatedSingles.map((seat) => seat.name),
      bestPair: adjacentBlocks.length
        ? `${adjacentBlocks[0].seats[0].name} + ${adjacentBlocks[0].seats[1].name}`
        : "",
    };
  }

  function formatLabel(attributes) {
    const names = (attributes ?? []).map((item) => item?.name).filter(Boolean);
    return names.length ? names.join(" + ") : "Standard";
  }

  async function getShowtimesForDate(yyyyMMdd) {
    patchSessionDate(yyyyMMdd);
    const data = await graphql(buildShowtimesQuery());
    const theatre = data?.viewer?.theatre;
    if (!theatre) throw new Error(`AMC could not find ${CONFIG.theatreName}.`);

    const matches = new Map();
    for (const format of theatre.formats?.items ?? []) {
      const label = formatLabel(format.attributes);
      for (const groupEdge of format.groups?.edges ?? []) {
        for (const showtimeEdge of groupEdge?.node?.showtimes?.edges ?? []) {
          const showtime = showtimeEdge?.node;
          if (!showtime?.showtimeId || !showtime?.showDateTimeUtc) continue;
          if (
            !String(showtime.movie?.name ?? "")
              .toLowerCase()
              .includes(CONFIG.movieName.toLowerCase())
          ) {
            continue;
          }
          if (businessDateFromUtc(showtime.showDateTimeUtc) !== yyyyMMdd) continue;

          const existing = matches.get(showtime.showtimeId);
          if (existing) {
            if (!existing.format.includes(label)) existing.format += ` / ${label}`;
          } else {
            matches.set(showtime.showtimeId, { ...showtime, format: label });
          }
        }
      }
    }
    return [...matches.values()];
  }

  function buildShowtimeUrl(showtime) {
    const businessDate = businessDateFromUtc(showtime.showDateTimeUtc);
    return `${CONFIG.amcUrl}/showtimes/all/${businessDate}/${CONFIG.theatreSlug}/all/${showtime.showtimeId}`;
  }

  function renderResults(results, errors) {
    if (results.length === 0) {
      resultsNode.innerHTML = `
        <div style="padding:16px;background:#fff4f5;border-radius:8px">
          No purchasable Odyssey seat maps were returned for Lincoln Square in the next ${CONFIG.days} days.
          ${errors.length ? `<div style="margin-top:8px;color:#8b0000">${escapeHtml(errors[0])}</div>` : ""}
        </div>`;
      return;
    }

    const rows = results
      .map((result) => {
        const pairCell = result.adjacentBlocks.length
          ? `<strong>${escapeHtml(result.bestPair)}</strong><br><span style="color:#555">${escapeHtml(result.adjacentBlocks.join(", "))}</span>`
          : '<span style="color:#999">None</span>';
        const singlesCell = result.singles.length
          ? escapeHtml(result.singles.join(", "))
          : '<span style="color:#999">None isolated</span>';
        return `
          <tr style="background:${result.isEvening ? "#edf8ef" : "#fff"}">
            <td>${escapeHtml(result.dateLabel)}</td>
            <td><strong>${escapeHtml(result.timeLabel)}</strong>${result.isEvening ? '<br><span style="color:#18712a">Evening</span>' : ""}</td>
            <td>${escapeHtml(result.format)}</td>
            <td>${pairCell}</td>
            <td>${singlesCell}</td>
            <td style="text-align:center">${result.totalAvailable}</td>
            <td><a href="${escapeHtml(result.url)}" target="_blank" rel="noopener" style="color:#b00020;font-weight:bold">Open seats</a></td>
          </tr>`;
      })
      .join("");

    resultsNode.innerHTML = `
      <p style="margin:0 0 12px">
        Adjacent blocks are listed best/most central first. Green rows are after 6 p.m.
        Wheelchair and companion positions are excluded.
      </p>
      <div style="overflow:auto">
        <table style="border-collapse:collapse;width:100%;min-width:1000px">
          <thead>
            <tr style="background:#222;color:#fff;text-align:left">
              <th style="padding:9px">Date</th>
              <th style="padding:9px">Time</th>
              <th style="padding:9px">Format</th>
              <th style="padding:9px">Adjacent seats</th>
              <th style="padding:9px">Isolated singles</th>
              <th style="padding:9px">Available</th>
              <th style="padding:9px">Seat map</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${errors.length ? `<details style="margin-top:12px"><summary>${errors.length} date request(s) had errors</summary><pre style="white-space:pre-wrap">${escapeHtml(errors.join("\n"))}</pre></details>` : ""}
    `;
  }

  const originalSessionCookie = getSessionCookie();
  const results = [];
  const errors = [];
  const checkedShowtimeIds = new Set();

  try {
    const dates = generateDates();
    for (let dateIndex = 0; dateIndex < dates.length; dateIndex += 1) {
      const yyyyMMdd = dates[dateIndex];
      setStatus(
        `Checking ${dateIndex + 1} of ${dates.length} dates · ${results.length} showtime(s) with available seats found`,
      );

      let showtimes = [];
      try {
        showtimes = await getShowtimesForDate(yyyyMMdd);
      } catch (error) {
        errors.push(`${yyyyMMdd}: ${error.message}`);
      }

      const sorted = showtimes.sort((a, b) => {
        const aHour = localDateParts(a.showDateTimeUtc).hour;
        const bHour = localDateParts(b.showDateTimeUtc).hour;
        const aEvening = aHour >= CONFIG.eveningHour ? 0 : 1;
        const bEvening = bHour >= CONFIG.eveningHour ? 0 : 1;
        return aEvening - bEvening || new Date(a.showDateTimeUtc) - new Date(b.showDateTimeUtc);
      });

      for (const showtime of sorted) {
        if (checkedShowtimeIds.has(showtime.showtimeId)) continue;
        checkedShowtimeIds.add(showtime.showtimeId);
        setStatus(
          `Checking seat map ${checkedShowtimeIds.size}: ${localDateParts(showtime.showDateTimeUtc).dateLabel} ${localDateParts(showtime.showDateTimeUtc).timeLabel}`,
        );

        try {
          const data = await graphql(buildSeatsQuery(showtime.showtimeId));
          const seats = data?.viewer?.showtime?.seatingLayout?.seats ?? [];
          const analysis = analyseSeats(seats);
          if (analysis.totalAvailable > 0) {
            const local = localDateParts(showtime.showDateTimeUtc);
            results.push({
              ...analysis,
              showtimeId: showtime.showtimeId,
              date: local.date,
              dateLabel: local.dateLabel,
              timeLabel: local.timeLabel,
              isEvening: local.hour >= CONFIG.eveningHour,
              format: showtime.format,
              url: buildShowtimeUrl(showtime),
            });
          }
        } catch (error) {
          errors.push(`Showtime ${showtime.showtimeId}: ${error.message}`);
        }
        await delay(CONFIG.requestDelayMs + Math.random() * 250);
      }

      await delay(CONFIG.requestDelayMs + Math.random() * 250);
    }

    results.sort((a, b) => {
      const pairRankA = a.adjacentBlocks.length ? 0 : 1;
      const pairRankB = b.adjacentBlocks.length ? 0 : 1;
      const eveningRankA = a.isEvening ? 0 : 1;
      const eveningRankB = b.isEvening ? 0 : 1;
      return (
        pairRankA - pairRankB ||
        eveningRankA - eveningRankB ||
        a.date - b.date ||
        a.timeLabel.localeCompare(b.timeLabel)
      );
    });

    renderResults(results, errors);
    setStatus(
      `Done · ${checkedShowtimeIds.size} seat map(s) checked · ${results.length} with available seats`,
    );
    console.table(
      results.map((result) => ({
        date: result.dateLabel,
        time: result.timeLabel,
        format: result.format,
        bestAdjacentPair: result.bestPair || "None",
        adjacentBlocks: result.adjacentBlocks.join(", ") || "None",
        singles: result.singles.join(", ") || "None",
        totalAvailable: result.totalAvailable,
        url: result.url,
      })),
    );
  } catch (error) {
    console.error(error);
    resultsNode.innerHTML = `<div style="padding:16px;background:#fff4f5;border-radius:8px;color:#8b0000"><strong>Scan stopped:</strong> ${escapeHtml(error.message)}</div>`;
    setStatus("Scan stopped with an error; see the message below.");
  } finally {
    if (originalSessionCookie) setSessionCookie(originalSessionCookie);
  }
})();
