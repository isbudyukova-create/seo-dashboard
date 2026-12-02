// ─── КОНФИГУРАЦИЯ ──────────────────────────────────────────────────────────
//
// Выгрузка помесячной частоты запросов из Вордстата (Yandex Search API v2)
// в общую таблицу Wordstat. Список запросов — лист wordstat_queries
// (колонки «Группа», «Запрос»), результат — лист wordstat
// (Месяц | Группа | Запрос | Частота), перезаписывается целиком.
//
// API-ключ НЕ хранится в коде: Настройки проекта → Свойства скрипта →
// WORDSTAT_API_KEY = <секретный ключ сервисного аккаунта>
//
// Добавление фраз с дашборда: скрипт опубликован как веб-приложение
// (выполнять от моего имени, доступ — все), дашборд шлёт POST в doPost.
// Адрес веб-приложения лежит в публичном коде страницы, поэтому
// добавления ограничены суточным лимитом ADDS_PER_DAY.

var WORDSTAT_SHEET_ID = '10rkYmnCrMATEzz3tQDLpuQItgW-IxI9dqodTUkiCnFU';
var FOLDER_ID         = 'b1gi139uocf6sl23ffqj';   // каталог в организации organization-sadokclinic
var REGIONS           = ['11079'];                // Нижегородская область
var FROM_DATE         = '2025-01-01';             // начало истории; конец — последний полный месяц

var QUERIES_SHEET = 'wordstat_queries';
var DATA_SHEETS   = {
  'динозубрик': 'динозубрик',
  'здоровенок': 'здоровенок',
  'садко': 'садко'
};
var API_URL       = 'https://searchapi.api.cloud.yandex.net/v2/wordstat/dynamics';
var ADDS_PER_DAY  = 30;                           // лимит добавлений с дашборда в сутки

// ─── ТОЧКИ ВХОДА ───────────────────────────────────────────────────────────

function updateWordstat() {
  try {
    var key = PropertiesService.getScriptProperties().getProperty('WORDSTAT_API_KEY');
    if (!key) throw new Error('Не задано свойство скрипта WORDSTAT_API_KEY');

    var ss       = SpreadsheetApp.openById(WORDSTAT_SHEET_ID);
    var queries  = readQueries(ss);
    var existing = readExistingWordstat(ss);
    var months   = expectedWordstatMonths();
    var lastFull = months.length ? months[months.length - 1] : null;
    Logger.log('Запросов: ' + queries.length + ', проверяем недостающие месяцы с ' + FROM_DATE);

    var rows = [], failed = [], requested = 0, actual = 0;
    for (var i = 0; i < queries.length; i++) {
      var q = queries[i];
      var from = firstMissingMonth(existing, q.group, q.query, months);
      if (!from) { actual++; continue; }
      requested++;
      var results = fetchDynamics(key, q.query, from);
      if (!results) { failed.push(q.query); continue; }
      results.forEach(function (r) {
        var date = r.date.slice(0, 10);
        var rowKey = wordstatRowKey(q.group, q.query, date);
        if (date <= lastFull && !existing[rowKey]) {
          rows.push([date, q.group, q.query, parseInt(r.count, 10) || 0]);
          existing[rowKey] = true;
        }
      });
      Utilities.sleep(200);
    }

    if (requested > 0 && failed.length === requested) {
      throw new Error('Яндекс отклонил все ' + requested + ' запросов. Новые данные не записаны.');
    }
    appendWordstatRows(ss, rows);
    Logger.log('Новых строк: ' + rows.length + ', запросов уже актуальны: ' + actual);
    if (failed.length) Logger.log('Без данных (' + failed.length + '): ' + failed.join(', '));

    var body = [
      'Обновление Вордстата завершено успешно.',
      'Всего отслеживается запросов: ' + queries.length,
      'Уже были актуальны: ' + actual,
      'Запрошено у API: ' + requested,
      'Добавлено новых строк: ' + rows.length,
      'Запросов без данных: ' + failed.length
    ];
    if (failed.length) body.push('', 'Без данных:', failed.join('\n'));
    sendWordstatReport('Вордстат обновлён успешно', body.join('\n'));
  } catch (err) {
    sendWordstatReport(
      'Ошибка обновления Вордстата',
      'Обновление Вордстата завершилось с ошибкой. Старые данные сохранены.\n\n' + String(err && err.stack || err)
    );
    throw err;
  }
}

function sendWordstatReport(subject, body) {
  try {
    var props = PropertiesService.getScriptProperties();
    var email = props.getProperty('WORDSTAT_NOTIFY_EMAIL') || Session.getEffectiveUser().getEmail();
    if (!email) {
      Logger.log('Почтовый отчёт не отправлен: не удалось определить адрес получателя');
      return;
    }
    MailApp.sendEmail(email, subject, body);
  } catch (mailErr) {
    Logger.log('Не удалось отправить почтовый отчёт: ' + mailErr);
  }
}

// Запустить вручную один раз после установки скрипта, чтобы Google запросил
// разрешение на отправку почтовых отчётов.
function authorizeWordstatEmail() {
  var props = PropertiesService.getScriptProperties();
  var email = props.getProperty('WORDSTAT_NOTIFY_EMAIL') || Session.getEffectiveUser().getEmail();
  if (!email) throw new Error('Не удалось определить адрес получателя. Задайте WORDSTAT_NOTIFY_EMAIL в свойствах скрипта.');
  MailApp.sendEmail(email, 'Почтовые отчёты Вордстата подключены', 'Разрешение получено. Ежемесячные отчёты будут приходить на этот адрес.');
}

// Раз в месяц, 5-го: проверяем данные за предыдущий полный месяц.
// Уже загруженные месяцы не запрашиваются и не перезаписываются.
var TRIGGER_DAY = 5;

function createMonthlyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'updateWordstat') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('updateWordstat')
    .timeBased().onMonthDay(TRIGGER_DAY).atHour(7).create();
  Logger.log('Триггер создан: ' + TRIGGER_DAY + '-го числа каждого месяца в 7:00');
}

// ─── ДОБАВЛЕНИЕ ФРАЗ С ДАШБОРДА ─────────────────────────────────────────────

// Тело запроса — JSON { group, phrase }, отправленный как text/plain
// (так браузер не делает предварительный CORS-запрос, который Apps Script не умеет)
function doPost(e) {
  var out;
  try {
    out = addPhrase(JSON.parse(e.postData.contents));
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Дописывает фразу в wordstat_queries и сразу выгружает её историю в wordstat,
// не дожидаясь ежемесячного запуска
function addPhrase(req) {
  var props = PropertiesService.getScriptProperties();

  var phrase = String(req.phrase || '').trim().toLowerCase().replace(/\s+/g, ' ');
  var group  = String(req.group || '').trim().toLowerCase();
  if (!phrase) return { ok: false, error: 'Пустая фраза' };
  if (phrase.length > 100 || phrase.split(' ').length > 7) return { ok: false, error: 'Слишком длинная фраза: не больше 7 слов' };
  if (!/^[a-zа-яё0-9 \-"!+]+$/.test(phrase)) return { ok: false, error: 'Можно только буквы, цифры, пробел и операторы Вордстата " ! + -' };

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss      = SpreadsheetApp.openById(WORDSTAT_SHEET_ID);
    var qSheet  = ss.getSheetByName(QUERIES_SHEET);
    var queries = readQueries(ss);
    // Группа — только существующая; пишем её так же, как она записана в листе
    var rawGroup = null;
    var values = qSheet.getDataRange().getValues();
    var gi = values[0].map(function (h) { return String(h).trim().toLowerCase(); }).indexOf('группа');
    for (var r = 1; r < values.length; r++) {
      if (String(values[r][gi]).trim().toLowerCase() === group) { rawGroup = String(values[r][gi]).trim(); break; }
    }
    if (!rawGroup) return { ok: false, error: 'Нет такой группы: ' + group };
    for (var i = 0; i < queries.length; i++) {
      if (queries[i].group === group && queries[i].query === phrase) return { ok: true, already: true };
    }

    var dayKey = 'adds_' + Utilities.formatDate(new Date(), 'Europe/Moscow', 'yyyy-MM-dd');
    var adds   = parseInt(props.getProperty(dayKey), 10) || 0;
    if (adds >= ADDS_PER_DAY) return { ok: false, error: 'Лимит ' + ADDS_PER_DAY + ' фраз в день исчерпан, попробуйте завтра' };

    var key = props.getProperty('WORDSTAT_API_KEY');
    if (!key) return { ok: false, error: 'Не задано свойство скрипта WORDSTAT_API_KEY' };
    var results = fetchDynamics(key, phrase, FROM_DATE);
    // Вордстат не ответил — фразу не добавляем, чтобы в списке не было строки без данных
    if (!results) return { ok: false, error: 'Вордстат не ответил, попробуйте позже' };

    var row = values[0].map(function (h) {
      var n = String(h).trim().toLowerCase();
      return n === 'группа' ? rawGroup : n === 'запрос' ? phrase : '';
    });
    qSheet.appendRow(row);
    var rows = results.map(function (x) { return [x.date.slice(0, 10), group, phrase, parseInt(x.count, 10) || 0]; });
    if (rows.length) {
      var sheetName = getDataSheetName(group);
      var dSheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
      if (dSheet.getLastRow() === 0) dSheet.appendRow(['Месяц', 'Группа', 'Запрос', 'Частота']);
      var start  = dSheet.getLastRow() + 1;
      dSheet.getRange(start, 1, rows.length, 1).setNumberFormat('@');
      dSheet.getRange(start, 1, rows.length, 4).setValues(rows);
    }
    props.setProperty(dayKey, String(adds + 1));
    return { ok: true, months: rows.length };
  } finally {
    lock.releaseLock();
  }
}

// ─── ОСНОВНАЯ ЛОГИКА ───────────────────────────────────────────────────────

function readQueries(ss) {
  var sheet = ss.getSheetByName(QUERIES_SHEET);
  if (!sheet) throw new Error('Нет листа ' + QUERIES_SHEET);
  var values = sheet.getDataRange().getValues();
  var head   = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var gi = head.indexOf('группа'), qi = head.indexOf('запрос');
  if (gi < 0 || qi < 0) throw new Error('В листе ' + QUERIES_SHEET + ' нужны колонки «Группа» и «Запрос»');

  var seen = {}, list = [];
  for (var r = 1; r < values.length; r++) {
    var group = String(values[r][gi]).trim().toLowerCase();
    var query = String(values[r][qi]).trim().toLowerCase().replace(/\s+/g, ' ');
    if (!group || !query) continue;
    var k = group + '|' + query;
    if (seen[k]) continue;
    seen[k] = true;
    list.push({ group: group, query: query });
  }
  return list;
}

// Частота по месяцам; без toDate API отдаёт месяцы по последний полный.
// null — запрос не удался после повторов
function fetchDynamics(key, phrase, from) {
  var payload = {
    phrase:   phrase,
    period:   'PERIOD_MONTHLY',
    fromDate: from + 'T00:00:00Z',
    regions:  REGIONS,
    folderId: FOLDER_ID
  };
  for (var attempt = 1; attempt <= 3; attempt++) {
    var resp = UrlFetchApp.fetch(API_URL, {
      method: 'post',
      contentType: 'application/json; charset=utf-8',
      headers: { Authorization: 'Api-Key ' + key },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code === 200) return JSON.parse(resp.getContentText()).results || [];
    Logger.log('«' + phrase + '»: HTTP ' + code + ' (попытка ' + attempt + ') ' + resp.getContentText().slice(0, 200));
    if (code === 400 || code === 401 || code === 403) return null;  // повтор не поможет
    Utilities.sleep(2000 * attempt);
  }
  return null;
}

function getDataSheetName(group) {
  var name = DATA_SHEETS[String(group || '').trim().toLowerCase()];
  if (!name) throw new Error('Для группы «' + group + '» не настроен отдельный лист');
  return name;
}

function wordstatRowKey(group, query, date) {
  return String(group || '').trim().toLowerCase() + '|' +
    String(query || '').trim().toLowerCase().replace(/\s+/g, ' ') + '|' + date;
}

function normalizeWordstatDate(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, 'Europe/Moscow', 'yyyy-MM-dd');
  }
  var match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? match[1] + '-' + match[2] + '-01' : '';
}

function readExistingWordstat(ss) {
  var existing = {};
  Object.keys(DATA_SHEETS).forEach(function (group) {
    var sheetName = DATA_SHEETS[group];
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet || sheet.getLastRow() < 2) return;
    var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
    values.forEach(function (row) {
      var date = normalizeWordstatDate(row[0]);
      var rowGroup = String(row[1] || group).trim().toLowerCase();
      var query = String(row[2] || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (date && query) existing[wordstatRowKey(rowGroup, query, date)] = true;
    });
  });
  return existing;
}

function expectedWordstatMonths() {
  var parts = FROM_DATE.split('-');
  var year = parseInt(parts[0], 10), month = parseInt(parts[1], 10) - 1;
  var now = new Date();
  var endYear = now.getFullYear(), endMonth = now.getMonth() - 1;
  while (endMonth < 0) { endMonth += 12; endYear--; }
  var months = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(year + '-' + ('0' + (month + 1)).slice(-2) + '-01');
    month++;
    if (month > 11) { month = 0; year++; }
  }
  return months;
}

function firstMissingMonth(existing, group, query, months) {
  for (var i = 0; i < months.length; i++) {
    if (!existing[wordstatRowKey(group, query, months[i])]) return months[i];
  }
  return null;
}

function appendWordstatRows(ss, rows) {
  var grouped = {};
  Object.keys(DATA_SHEETS).forEach(function (group) { grouped[group] = []; });
  rows.forEach(function (row) {
    var group = String(row[1] || '').trim().toLowerCase();
    if (!grouped[group]) throw new Error('Для группы «' + row[1] + '» не настроен отдельный лист');
    grouped[group].push(row);
  });

  Object.keys(DATA_SHEETS).forEach(function (group) {
    var groupRows = grouped[group];
    if (!groupRows.length) return;
    groupRows.sort(function (a, b) {
      return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : a[0] < b[0] ? -1 : 1;
    });
    var sheetName = DATA_SHEETS[group];
    var sheet = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
    if (sheet.getLastRow() === 0) sheet.appendRow(['Месяц', 'Группа', 'Запрос', 'Частота']);
    var start = sheet.getLastRow() + 1;
    // Месяц пишем текстом: иначе Таблицы превратят его в дату с форматом локали
    sheet.getRange(start, 1, groupRows.length, 1).setNumberFormat('@');
    sheet.getRange(start, 1, groupRows.length, 4).setValues(groupRows);
  });
}
