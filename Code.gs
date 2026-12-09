/**
 * Google Apps Script backend for eeeegorikkkk quiz.
 *
 * After editing this file in Apps Script, deploy a NEW VERSION of the Web App.
 * Attempts keeps the technical attempt/answer payload for one-attempt enforcement.
 * Results is the clean organizer-facing table: username, time, score.
 *
 * Username is not Telegram-verified. A participant can enter another username.
 */
const FORM_ID = "PASTE_GOOGLE_FORM_ID_HERE";
const QUIZ_SECONDS = 20 * 60;
const CONTEST_START = new Date("2026-12-10T00:00:00+05:00").getTime();
const CONTEST_END = new Date("2026-12-14T00:00:00+05:00").getTime();
// Пока идёт тестирование сайта, оставь false. Перед официальным запуском 10 декабря поставь true.
const ENFORCE_CONTEST_WINDOW = true;
const ATTEMPTS_SHEET = "Attempts";
const RESULTS_SHEET = "Результаты";
const VISITS_SHEET = "Посещения";

const ANSWER_KEY = ["Голубые","Блонд","Екатеринбург","Свердловская область","Почти 2 года","Ничего из перечисленного","Никого","20 января 2025 года","С учителем английского","Костя","Nikimaan","Kapacuk93k","Георгий","«SMP-выживание»","mc.reallyworld.me","Ничего из перечисленного","Amazing Online","«Столбы Стримера»","«Шепот 10 минут»","Попугаи","Плохое (шумы и хрипы)","Никто / ничто из списка","the_collest_noob","«Столбы Стримера»","Windows","Даниил","Ничего из перечисленного","«Доллары»","Более 15 часов","Свадебное бюро «Узкий Глаз»","MiniGamesTwitch.aternos.me","Дай бог в +30","«Тише Тише»","Abemax","«Заказ музыки»","Никакой постоянной фразы нет","Genshin Impact","«Гоша»","Cry of Fear","Twitch-аккаунт (создал заранее)","«Легенда на Егоре»","«Лютый сейф в Майнкрафт»","«Как скачать Soup IP Visual — лучший бесплатный визуал»","«Подарок в Telegram за 15 звёзд»","Вообще не проходил на стриме","Стрима вообще не было","Да, медали реально есть","Стрима был — но ПК не потянул, пришлось офнуть","Да, но в маске","Да, проводил, но прервал","Охотно верим, отлетел за софт","Враньё, IRL-стримы были","Ага, конечно, палил","Да, отлетал в бан","Фейк, свой бот у него есть","Было дело, взламывали аккаунт","Да, такой марафон был","Неправда, Roblox в этом году был","Враньё, своя команда была","Было дело","Неправда, железо слабоватое","Да, постоянно ставил праздничные","Правда, мышка реально мешала на стримах","Да, зрители уже видели","Было такое, не выдумка","Не, ему всё равно / арты были","Нет, нету, ложь"];

function doGet(e) {
  const params = e && e.parameter ? e.parameter : {};
  const callback = params.callback;

  try {
    if (params.action === "start") {
      const username = normalizeUsername_(params.username);
      const attemptId = normalizeAttemptId_(params.attemptId);
      if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) return jsonp_(callback, { ok:false, error:"INVALID_USERNAME" });
      if (!attemptId) return jsonp_(callback, { ok:false, error:"MISSING_ATTEMPT_ID" });
      const lock = LockService.getScriptLock();
      // Keep the lock wait shorter than the browser timeout so a busy server
      // returns a useful error instead of leaving the quiz frozen.
      lock.waitLock(8000);
      try { return jsonp_(callback, startAttempt_(username, attemptId)); }
      finally { lock.releaseLock(); }
    }

    if (params.action === "recent") {
      return jsonp_(callback, { ok:true, participants:recentParticipants_() });
    }

    if (params.action === "visit") {
      const sessionId = String(params.sid || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!sessionId) return jsonp_(callback, { ok:false, error:"MISSING_SESSION_ID" });

      const browser = String(params.browser || "Не определён").replace(/[\\r\\n]/g, " ").slice(0, 32);
      const platform = String(params.platform || "Не определена").replace(/[\\r\\n]/g, " ").slice(0, 32);
      const cache = CacheService.getScriptCache();
      const cacheKey = "visit_" + sessionId;
      const lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        if (cache.get(cacheKey)) {
          return jsonp_(callback, { ok:true, recorded:false, duplicate:true });
        }

        const sheet = visitsSheet_();
        // Cache is the fast path. This short fallback also protects against a cache
        // eviction between two quick reloads in the same browser session.
        const lastRow = sheet.getLastRow();
        if (lastRow > 1) {
          const fromRow = Math.max(2, lastRow - 1999);
          const ids = sheet.getRange(fromRow, 4, lastRow - fromRow + 1, 1).getValues();
          if (ids.some(row => String(row[0]) === sessionId)) {
            cache.put(cacheKey, "1", 21600);
            return jsonp_(callback, { ok:true, recorded:false, duplicate:true });
          }
        }

        sheet.appendRow([new Date(), browser, platform, sessionId]);
        cache.put(cacheKey, "1", 21600);
        return jsonp_(callback, { ok:true, recorded:true, duplicate:false });
      } finally {
        lock.releaseLock();
      }
    }

    return json_({
      ok: true,
      service: "contest-backend",
      message: "Backend is online",
      answerKeyLength: ANSWER_KEY.length,
      contestStart: new Date(CONTEST_START).toISOString(),
      contestEnd: new Date(CONTEST_END).toISOString()
    });
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    // JSONP lets the browser receive a useful error even though Apps Script's
    // ContentService response is cross-origin.
    if (callback) return jsonp_(callback, { ok:false, error:"VISIT_WRITE_FAILED", details:message });
    return json_({ ok:false, error:"BACKEND_GET_FAILED", details:message });
  }
}

function jsonp_(callback, payload) {
  const name = String(callback || "");
  if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,80}$/.test(name)) return json_({ok:false,error:"INVALID_CALLBACK"});
  return ContentService.createTextOutput(name + "(" + JSON.stringify(payload) + ");")
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

function visitsSheet_() {
  let spreadsheetId = PropertiesService.getScriptProperties().getProperty("ATTEMPTS_SPREADSHEET_ID");
  // Initialize the shared spreadsheet automatically if the visit logger is the first endpoint used.
  if (!spreadsheetId) {
    attemptsSheet_();
    spreadsheetId = PropertiesService.getScriptProperties().getProperty("ATTEMPTS_SPREADSHEET_ID");
  }
  if (!spreadsheetId) throw new Error("SPREADSHEET_NOT_CONFIGURED");
  const ss = SpreadsheetApp.openById(spreadsheetId);
  ss.setSpreadsheetTimeZone("Asia/Yekaterinburg");
  let sheet = ss.getSheetByName(VISITS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(VISITS_SHEET);
    sheet.appendRow(["Дата и время", "Браузер", "Платформа", "Анонимная сессия"]);
    sheet.setFrozenRows(1);
    sheet.getRange(1,1,1,4).setFontWeight("bold");
    sheet.setColumnWidths(1,4,190);
  }
  if (sheet.getLastRow() > 1) sheet.getRange(2,1,sheet.getLastRow()-1,1).setNumberFormat("dd.MM.yyyy HH:mm:ss");
  return sheet;
}

function recentParticipants_() {
  const id = PropertiesService.getScriptProperties().getProperty("ATTEMPTS_SPREADSHEET_ID");
  if (!id) return [];
  const ss = SpreadsheetApp.openById(id);
  const sheet = ss.getSheetByName(RESULTS_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2,1,sheet.getLastRow()-1,4).getValues();
  return rows.filter(r => {
      const status = String(r[3] || "");
      const hasSavedResult = /\d+%/.test(String(r[2] || ""));
      return hasSavedResult && (status === "Отправлено" || status === "Время истекло");
    })
    .sort((a,b) => new Date(b[1]).getTime() - new Date(a[1]).getTime())
    .slice(0,5).map(r => ({ username:maskUsername_(r[0]), timestamp:new Date(r[1]).toISOString() }));
}

function maskUsername_(value) {
  const name = String(value || "").replace(/^@+/, "");
  if (name.length <= 4) return name.slice(0,1) + "****";
  return name.slice(0,2) + "****" + name.slice(-2);
}

function doPost(e) {
  const params = e && e.parameter ? e.parameter : {};
  const callbackToken = String(params.callbackToken || "");
  const lock = LockService.getScriptLock();
  let result = { ok:false, error:"UNKNOWN_ERROR" };
  let lockAcquired = false;
  try {
    lock.waitLock(12000);
    lockAcquired = true;
    const body = JSON.parse(params.payload || "{}");
    const action = String(body.action || "");
    const username = normalizeUsername_(body.username);
    const attemptId = normalizeAttemptId_(body.attemptId);

    if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) {
      result = { ok:false, error:"INVALID_USERNAME" };
    } else if (!attemptId) {
      result = { ok:false, error:"MISSING_ATTEMPT_ID" };
    } else if (action === "start") {
      result = startAttempt_(username, attemptId);
    } else if (action === "submit") {
      const sheet = attemptsSheet_();
      const row = findAttemptRow_(sheet, attemptId);
      if (!row) {
        result = { ok:false, error:"NO_ATTEMPT" };
      } else {
        const startedAtTime = new Date(sheet.getRange(row, 4).getValue()).getTime();
        if (ENFORCE_CONTEST_WINDOW && (!isContestOpen_() || !(startedAtTime >= CONTEST_START && startedAtTime < CONTEST_END))) {
          result = { ok:false, error:"CONTEST_CLOSED" };
        } else {
          const savedUsername = normalizeUsername_(sheet.getRange(row, 1).getValue());
          const status = String(sheet.getRange(row, 3).getValue());
          if (savedUsername !== username) {
            result = { ok:false, error:"ATTEMPT_USER_MISMATCH" };
          } else if (status === "submitted" || status === "expired") {
            // Idempotent retry: if the first response was lost after the write,
            // the participant can safely retry and receive a positive receipt.
            const savedAnswers = JSON.parse(String(sheet.getRange(row, 6).getValue() || "[]"));
            const savedScore = calculateScore_(savedAnswers);
            const savedAward = savedScore === null ? "Ожидает ключ" : (savedScore === 100 ? "15 Telegram Stars" : (savedScore >= 75 ? "VIP Twitch" : "Без награды"));
            upsertResult_(resultsSheet_(), username, attemptId, sheet.getRange(row, 4).getValue(), new Date(), savedScore === null ? "Ожидает ключ" : savedScore + "% · " + savedAward, status === "expired" ? "Время истекло" : "Отправлено");
            result = { ok:true, status:status, duplicate:true, scorePercent:savedScore };
          } else if (status !== "started") {
            result = { ok:false, error:"ALREADY_SUBMITTED" };
          } else {
            const deadline = new Date(sheet.getRange(row, 5).getValue()).getTime();
            const expired = Date.now() > deadline;
            const answers = Array.isArray(body.answers) ? body.answers : [];
            const submittedAt = new Date();
            const score = calculateScore_(answers);
            const nextStatus = expired ? "expired" : "submitted";
            // Persist answers and status before creating the organizer-facing result.
            sheet.getRange(row, 6).setValue(JSON.stringify(answers));
            sheet.getRange(row, 3).setValue(nextStatus);
            const award = score === null ? "Ожидает ключ" : (score === 100 ? "15 Telegram Stars" : (score >= 75 ? "VIP Twitch" : "Без награды"));
            upsertResult_(resultsSheet_(), username, attemptId, sheet.getRange(row, 4).getValue(), submittedAt, score === null ? "Ожидает ключ" : score + "% · " + award, expired ? "Время истекло" : "Отправлено");
            let formWarning = "";
            if (FORM_ID && FORM_ID !== "PASTE_GOOGLE_FORM_ID_HERE") {
              try { submitToGoogleForm_(username, answers); }
              catch (formErr) { formWarning = "Google Form: " + String(formErr); }
            }
            result = { ok:true, status:nextStatus, scorePercent:score, formWarning:formWarning };
          }
        }
      }
    } else {
      result = { ok:false, error:"UNKNOWN_ACTION" };
    }
  } catch (err) {
    result = { ok:false, error:String(err && err.message ? err.message : err) };
  } finally {
    if (lockAcquired) lock.releaseLock();
  }

  // When the browser supplies a one-time token, return an iframe-safe receipt.
  // The client accepts it only from the exact iframe window and with this token.
  if (/^[A-Za-z0-9_-]{16,100}$/.test(callbackToken)) {
    const message = JSON.stringify({ token:callbackToken, result:result }).replace(/</g, "\\u003c");
    return HtmlService.createHtmlOutput('<!doctype html><meta charset="utf-8"><script>parent.postMessage(' + message + ', "*");</script>')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return json_(result);
}

function startAttempt_(username, attemptId) {
  if (ENFORCE_CONTEST_WINDOW && !isContestOpen_()) return { ok:false, error:"CONTEST_CLOSED" };
  const sheet = attemptsSheet_();
  const last = sheet.getLastRow();
  let usernameRow = 0;
  let attemptRow = 0;
  if (last >= 2) {
    const values = sheet.getRange(2, 1, last - 1, 7).getValues();
    const wanted = String(username).toLowerCase();
    for (let i = values.length - 1; i >= 0; i--) {
      const rowName = String(values[i][0] || "").replace(/^@+/, "").toLowerCase();
      const rowAttempt = String(values[i][6] || "");
      if (!usernameRow && rowName === wanted) usernameRow = i + 2;
      if (!attemptRow && rowAttempt === attemptId) attemptRow = i + 2;
    }
  }
  // Also honor older result rows if the technical Attempts row was removed manually.
  if (!usernameRow) {
    const resultSheet = resultsSheet_();
    const resultLast = resultSheet.getLastRow();
    if (resultLast >= 2) {
      const names = resultSheet.getRange(2, 1, resultLast - 1, 1).getValues();
      const wanted = String(username).toLowerCase();
      if (names.some(r => String(r[0] || "").replace(/^@+/, "").toLowerCase() === wanted)) {
        return { ok:false, error:"USERNAME_ALREADY_USED" };
      }
    }
  }
  // Refreshes reuse the same browser-stored attempt ID. A new ID for an already-used
  // username is rejected, including attempts started from another device/browser.
  if (usernameRow && (!attemptRow || usernameRow !== attemptRow)) {
    return { ok:false, error:"USERNAME_ALREADY_USED" };
  }
  if (attemptRow) {
    const status = String(sheet.getRange(attemptRow, 3).getValue());
    const deadline = new Date(sheet.getRange(attemptRow, 5).getValue()).getTime();
    if (status === "submitted" || status === "expired") return { ok:false, error:"ALREADY_USED", status };
    if (status === "started" && deadline > Date.now()) {
      const startedAt = sheet.getRange(attemptRow, 4).getValue();
      upsertResult_(resultsSheet_(), username, attemptId, startedAt, "", "—", "В процессе");
      return { ok:true, resumed:true, startedAt:new Date(startedAt).toISOString(), deadline:new Date(deadline).toISOString() };
    }
    sheet.getRange(attemptRow, 3).setValue("expired");
    upsertResult_(resultsSheet_(), username, attemptId, sheet.getRange(attemptRow, 4).getValue(), "", "—", "Время истекло");
    return { ok:false, error:"ATTEMPT_EXPIRED" };
  }
  const started = new Date();
  const deadline = new Date(started.getTime() + QUIZ_SECONDS * 1000);
  sheet.appendRow([username, started, "started", started, deadline, "", attemptId]);
  upsertResult_(resultsSheet_(), username, attemptId, started, "", "—", "В процессе");
  return { ok:true, resumed:false, startedAt:started.toISOString(), deadline:deadline.toISOString() };
}

function attemptsSheet_() {
  const props = PropertiesService.getScriptProperties();
  let spreadsheetId = props.getProperty("ATTEMPTS_SPREADSHEET_ID");
  let ss;
  if (spreadsheetId) ss = SpreadsheetApp.openById(spreadsheetId);
  else {
    ss = SpreadsheetApp.create("Журнал попыток конкурса eeeegorikkkk");
    props.setProperty("ATTEMPTS_SPREADSHEET_ID", ss.getId());
  }
  let sheet = ss.getSheetByName(ATTEMPTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(ATTEMPTS_SHEET);
    sheet.appendRow(["username", "createdAt", "status", "startedAt", "deadline", "answersJson", "attemptId"]);
  } else if (sheet.getLastColumn() < 7) {
    sheet.getRange(1, 7).setValue("attemptId");
  }
  return sheet;
}

function resultsSheet_() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty("ATTEMPTS_SPREADSHEET_ID"));
  let sheet = ss.getSheetByName(RESULTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(RESULTS_SHEET);
    sheet.appendRow(["Telegram username", "Дата и время", "Результат", "Статус", "attemptId"]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 4).setFontWeight("bold");
    sheet.setColumnWidths(1, 4, 190);
    // Bring earlier test attempts into the clean summary using their recorded start time.
    const attempts = ss.getSheetByName(ATTEMPTS_SHEET);
    if (attempts && attempts.getLastRow() > 1) {
      const rows = attempts.getRange(2, 1, attempts.getLastRow() - 1, 6).getValues();
      const summaryRows = rows.map(row => [
        "@" + String(row[0] || "").replace(/^@+/, ""),
        row[1] || row[3] || new Date(),
        "Ожидает ключ",
        row[2] === "submitted" ? "Отправлено" : (row[2] === "expired" ? "Время истекло" : "В процессе")
      ]);
      if (summaryRows.length) sheet.getRange(2, 1, summaryRows.length, 4).setValues(summaryRows);
      if (summaryRows.length) sheet.getRange(2, 2, summaryRows.length, 1).setNumberFormat("dd.MM.yyyy HH:mm:ss");
    }
  }
  if (sheet.getLastColumn() < 5) sheet.getRange(1, 5).setValue("attemptId");
  return sheet;
}

function upsertResult_(sheet, username, attemptId, startedAt, submittedAt, score, status) {
  const last = sheet.getLastRow();
  let target = 0;
  if (last >= 2) {
    const values = sheet.getRange(2, 5, last - 1, 1).getValues();
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][0]) === attemptId) { target = i + 2; break; }
    }
  }
  if (!target) target = sheet.getLastRow() + 1;
  const dateValue = submittedAt || startedAt || new Date();
  sheet.getRange(target, 1, 1, 5).setValues([["@" + username, dateValue, score || "—", status, attemptId]]);
  sheet.getRange(target, 2).setNumberFormat("dd.MM.yyyy HH:mm:ss");
}

function calculateScore_(answers) {
  if (!Array.isArray(ANSWER_KEY) || ANSWER_KEY.length !== 67) return null;
  let correct = 0, scored = 0;
  for (let i = 0; i < ANSWER_KEY.length; i++) {
    const expected = ANSWER_KEY[i];
    if (expected === null || expected === undefined || expected === "") continue;
    scored++;
    const actualEntry = answers[i] || {};
    const actual = actualEntry.answer;
    const norm = value => String(value == null ? "" : value).trim().toLowerCase();
    if (Array.isArray(expected)) {
      const a = Array.isArray(actual) ? actual.map(norm).sort() : [norm(actual)];
      const e = expected.map(norm).sort();
      if (JSON.stringify(a) === JSON.stringify(e)) correct++;
    } else if (norm(actual) === norm(expected)) correct++;
  }
  return scored ? Math.round(correct / scored * 100) : null;
}



function isContestOpen_() {
  const now = Date.now();
  return now >= CONTEST_START && now < CONTEST_END;
}

// Find the exact attempt created by action=start. Do not filter by contest dates here:
// the old version created a row before the start date but then could not find that same
// row during submit, leaving the participant permanently at "В процессе".
function findAttemptRow_(sheet, attemptId) {
  const last = sheet.getLastRow();
  if (last < 2 || sheet.getLastColumn() < 7) return 0;
  const values = sheet.getRange(2, 7, last - 1, 1).getValues();
  for (let i = values.length - 1; i >= 0; i--) {
    if (String(values[i][0]) === attemptId) return i + 2;
  }
  return 0;
}
function normalizeAttemptId_(value) {
  const id = String(value || "").trim();
  return /^[A-Za-z0-9_-]{16,80}$/.test(id) ? id : "";
}
function normalizeUsername_(value) { return String(value || "").trim().replace(/^@+/, ""); }

// Run manually once in Apps Script to create all three tabs in the same spreadsheet
// and print the exact spreadsheet URL in the execution log.
function setupSheets() {
  const attempts = attemptsSheet_();
  const results = resultsSheet_();
  const visits = visitsSheet_();
  const ss = attempts.getParent();
  Logger.log("Spreadsheet URL: " + ss.getUrl());
  Logger.log("Sheets ready: " + [attempts.getName(), results.getName(), visits.getName()].join(", "));
  return { spreadsheetUrl: ss.getUrl(), sheets: [attempts.getName(), results.getName(), visits.getName()] };
}

function submitToGoogleForm_(username, answers) {
  const form = FormApp.openById(FORM_ID);
  const response = form.createResponse();
  const items = form.getItems();
  const byTitle = {};
  items.forEach(item => byTitle[item.getTitle().trim()] = item);
  const usernameItem = byTitle["Telegram username"];
  if (usernameItem && usernameItem.getType() === FormApp.ItemType.TEXT) {
    response.withItemResponse(usernameItem.asTextItem().createResponse(username));
  }
  answers.forEach(entry => {
    const item = byTitle[String(entry.question || "").trim()];
    if (!item) return;
    const value = entry.answer;
    switch (item.getType()) {
      case FormApp.ItemType.TEXT: response.withItemResponse(item.asTextItem().createResponse(String(value || ""))); break;
      case FormApp.ItemType.PARAGRAPH_TEXT: response.withItemResponse(item.asParagraphTextItem().createResponse(String(value || ""))); break;
      case FormApp.ItemType.MULTIPLE_CHOICE: if (value) response.withItemResponse(item.asMultipleChoiceItem().createResponse(String(value))); break;
      case FormApp.ItemType.LIST: if (value) response.withItemResponse(item.asListItem().createResponse(String(value))); break;
      case FormApp.ItemType.CHECKBOX: response.withItemResponse(item.asCheckboxItem().createResponse(Array.isArray(value) ? value.map(String) : [])); break;
    }
  });
  response.submit();
}
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }


/**
 * Manual regression test: run testAnswerKey_() in Apps Script.
 * Expected results: all 67 keyed answers correct = 100%; all keyed answers wrong = 0%.
 */
function testAnswerKey_() {
  if (!Array.isArray(ANSWER_KEY) || ANSWER_KEY.length !== 67) throw new Error("ANSWER_KEY must contain exactly 67 entries");
  const full = ANSWER_KEY.map((answer, i) => ({ question: "Q" + (i + 1), answer: Array.isArray(answer) ? answer.slice() : (answer || "any answer") }));
  const expectedTotal = ANSWER_KEY.filter(v => v !== null && v !== undefined && v !== "").length;
  const correct = calculateScore_(full);
  if (correct !== 100) throw new Error("All keyed answers must score 100%, got " + correct);
  const wrong = full.map((entry, i) => ({ ...entry, answer: ANSWER_KEY[i] ? "__wrong__" : entry.answer }));
  const zero = calculateScore_(wrong);
  if (zero !== 0) throw new Error("All wrong keyed answers must score 0%, got " + zero);
  return { entries: ANSWER_KEY.length, scoredQuestions: expectedTotal, allCorrect: correct, allWrong: zero };
}
