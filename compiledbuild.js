if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config()
}


const Item = require('./models/Item')

const AttendancePoint = require(
  './models/AttendancePoint'
);

const AttendancePointRecommendation =
  require(
    './models/AttendancePointRecommendation'
  );

const {
  STORE_LIST,
  ALL_STORES_VALUE,
  ACCESS_ROLES,
  getCanonicalStoreName,
  normalizeStoreList
} = require('./models/stores');

async function seedIfEmpty() {
  const count = await Item.countDocuments()
  if (count === 0) {
    console.log("Seeding items...")

    const items = ["FloorSpace"]
    for (let i = 1; i <= 108; i++) {
      items.push(`FloorSpace${i}`)
    }

    await Item.insertMany(items.map(i => ({ item_id: i })))
    console.log("✅ Items seeded")
  }
}

seedIfEmpty()

const crypto = require('crypto')
const path = require('path')
const express = require('express')
const bcrypt = require('bcrypt')
const jwt = require('jsonwebtoken')
const cookieParser = require('cookie-parser')

const app = express()
app.set('trust proxy', 1);
app.disable('x-powered-by')

// Browser security headers on every response. The pages use inline scripts,
// so the CSP doesn't restrict scripts; it stops other sites framing the app
// (clickjacking), plugins, <base> tag hijacking and off-site form posts.
// Referrer-Policy keeps tokens in reset/verify URLs from leaking to other
// sites (e.g. Google Fonts).
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'"
  })
  if (req.secure) {
    res.set('Strict-Transport-Security', 'max-age=15552000')
  }
  next()
})
const mongoose = require('mongoose')
const User = require('./models/User')
const LoginThrottle = require('./models/LoginThrottle')
const PostedSchedule = require('./models/PostedSchedule')
const HoursBudget = require('./models/HoursBudget')
const PaychexEmployeeLink = require('./models/PaychexEmployeeLink')
const PaychexSentShift = require('./models/PaychexSentShift')
const PtoHours = require('./models/PtoHours')
const SickDay = require('./models/SickDay')
const PreviousWeekReview = require('./models/PreviousWeekReview')
const WeeklyHours = require('./models/WeeklyHours')
const { buildBackup } = require('./lib/backup')
const { buildPreviousWeekReport, renderPreviousWeekPdf } = require('./lib/previousWeekReport')
const scheduleEmails = require('./lib/scheduleEmails')
const outlookCalendar = require('./lib/outlookCalendar')
const SCHEDULE_STORES = require('./config/scheduleStores')
const TimeOffRequest = require('./models/TimeOffRequest')
const EmployeeAvailability = require('./models/EmployeeAvailability')
const ItemMonthStatus = require('./models/ItemMonthStatus')
const ItemRequest = require('./models/ItemRequest')
const ScheduleSettings = require(
  './models/ScheduleSettings'
)
const ScheduleTemplate = require('./models/ScheduleTemplate')
const ScheduleDraft = require('./models/ScheduleDraft')
const StoreHours = require('./models/StoreHours')
const DailyResponsibility = require('./models/DailyResponsibility')
const { TaskBoard, TaskBoardDay } = require('./models/TaskBoard')
const ScheduleReply = require('./models/ScheduleReply')
const ShiftSwap = require('./models/ShiftSwap')
const AttendanceOvertimeReview = require(
  './models/AttendanceOvertimeReview'
);
const cron = require('node-cron');
// ------------------------
// EMAIL (Brevo HTTPS API — Render blocks outbound SMTP)
// ------------------------

const BREVO_SEND_URL =
  'https://api.brevo.com/v3/smtp/email';

// Sends one Brevo request for a single recipient.
// Returns the Brevo messageId.
async function sendBrevoEmail({
  to,
  subject,
  text,
  html,
  attachments
}) {
  const body = {
    sender: {
      name:
        process.env.EMAIL_FROM_NAME ||
        'Delaney App',

      email:
        process.env.EMAIL_FROM
    },

    to: [{ email: to }],

    subject
  };

  // Brevo rejects empty content fields
  if (html) body.htmlContent = html;
  if (text) body.textContent = text;

  // [{ name, content: base64 }]
  if (attachments?.length) body.attachment = attachments;

  const response = await fetch(
    BREVO_SEND_URL,
    {
      method: 'POST',

      headers: {
        'api-key':
          process.env.BREVO_API_KEY,

        'content-type':
          'application/json',

        accept:
          'application/json'
      },

      body:
        JSON.stringify(body)
    }
  );

  const data = await response
    .json()
    .catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.message ||
      `The email provider rejected the message (HTTP ${response.status}).`
    );
  }

  return data.messageId || '';
}

// Each recipient gets a separate email, so one bad address does not
// block the others and recipients do not see each other's addresses.
// Throws only if every recipient failed.
async function sendEmail({
  to,
  subject,
  text,
  html,
  attachments
}) {
  if (!process.env.BREVO_API_KEY) {
    throw new Error(
      'BREVO_API_KEY is not configured.'
    );
  }

  if (!process.env.EMAIL_FROM) {
    throw new Error(
      'EMAIL_FROM is not configured.'
    );
  }

  const recipients =
    Array.isArray(to)
      ? to
      : [to];

  const cleanRecipients = [
    ...new Set(
      recipients
        .map(value =>
          String(value || '').trim()
        )
        .filter(Boolean)
    )
  ];

  if (!cleanRecipients.length) {
    throw new Error(
      'At least one email recipient is required.'
    );
  }

  const cleanSubject =
    String(subject || '').trim();

  const results = await Promise.allSettled(
    cleanRecipients.map(recipient =>
      sendBrevoEmail({
        to: recipient,
        subject: cleanSubject,
        text: String(text || ''),
        html: String(html || ''),
        attachments
      })
    )
  );

  const sent = [];
  const failed = [];

  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      sent.push({
        to: cleanRecipients[index],
        id: result.value
      });
    } else {
      failed.push({
        to: cleanRecipients[index],
        error: result.reason?.message || String(result.reason)
      });
    }
  });

  if (failed.length) {
    console.error(
      'Brevo email errors:',
      failed
    );
  }

  if (!sent.length) {
    throw new Error(
      failed[0]?.error ||
      'The email provider rejected the message.'
    );
  }

  console.log(
    'Brevo email accepted:',
    {
      sent,
      subject: cleanSubject
    }
  );

  return {
    id: sent[0].id,
    sent,
    failed
  };
}

// ------------------------
// EMAILS TO EMPLOYEES (relayed through tech@)
// ------------------------
//
// Some outside mail systems block or junk the app's emails. With relaying
// on, emails meant for an employee (email confirmation, access decisions,
// password resets) go to USER_EMAIL_RELAY_TO (default
// tech@delaneyliquors.com) instead, with "[Delaney relay]" in the subject and
// labeled lines at the top saying who they're for:
//
//   RELAY-KEY:     USER_EMAIL_RELAY_KEY, so the flow can tell these apart
//                  from anything else sent to that mailbox
//   RELAY-TO / RELAY-NAME / RELAY-TYPE / RELAY-SUBJECT / RELAY-LINK
//   ----- MESSAGE ----- ... ----- END MESSAGE -----   the text to send on
//
// A Power Automate flow on that mailbox checks the key and sends the message
// on from our own domain. Each label appears once, before the message, so
// the flow should read the FIRST match. Set USER_EMAIL_RELAY_TO to an empty
// value to send directly. Without USER_EMAIL_RELAY_KEY nothing is relayed
// (emails go directly), so the flow never acts on an unkeyed email.

const USER_EMAIL_RELAY_SUBJECT_TAG = '[Delaney relay]'
let warnedNoRelayKey = false

function userEmailRelay() {
  const to = String(process.env.USER_EMAIL_RELAY_TO ?? 'tech@delaneyliquors.com').trim()
  const key = String(process.env.USER_EMAIL_RELAY_KEY || '').trim()
  if (!to) return null
  if (!key) {
    if (!warnedNoRelayKey) {
      console.warn('USER_EMAIL_RELAY_KEY is not set: emails to employees are sent directly, not relayed.')
      warnedNoRelayKey = true
    }
    return null
  }
  return { to, key }
}

// type: verify-email | verified | access-approved | access-denied | password-reset
async function sendUserEmail({ to, name, type, subject, text, html, link }) {
  const relay = userEmailRelay()
  if (!relay) return sendEmail({ to, subject, text, html })

  // One line each, and no label text, so a name or reason can't pose as a
  // label of its own
  const oneLine = value => String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/RELAY-/gi, 'RELAY ')
    .trim()
  // ...and the message can't contain the labels or the end marker
  const message = String(text || '')
    .trim()
    .replace(/RELAY-/gi, 'RELAY ')
    .replace(/-{5,}/g, '—')

  const lines = [
    `RELAY-KEY: ${relay.key}`,
    `RELAY-TO: ${oneLine(to)}`,
    `RELAY-NAME: ${oneLine(name)}`,
    `RELAY-TYPE: ${type}`,
    `RELAY-SUBJECT: ${oneLine(subject)}`,
    `RELAY-LINK: ${oneLine(link)}`,
    '----- MESSAGE -----',
    message,
    '----- END MESSAGE -----'
  ]

  return sendEmail({
    to: relay.to,
    subject: `${USER_EMAIL_RELAY_SUBJECT_TAG} ${oneLine(subject)}`,
    text: lines.join('\n'),
    html: lines.join('\n').split('\n').map(line => escapeHtml(line)).join('<br>')
  })
}


// ------------------------
// DB SETUP
// ------------------------

// Only the Images folder is public. Serving __dirname exposed the server
// source, views and database files.
app.use(
  '/Images',
  express.static(path.join(__dirname, 'Images'))
)


// Without a database every page fails, so if the first connection can't be
// made, stop: Render then restarts the service and tries again
mongoose.connect(process.env.MONGO_URI)
  .catch(err => {
    console.error('Could not connect to MongoDB; shutting down so the service restarts:', err)
    process.exit(1)
  })
  .then(async () => {
    console.log("MongoDB connected ✅")
    try {
      await migrateUserRoles()
      await linkItemRequestsToUsers()
      await backfillWeekHistory()
      await backfillWeeklyHours()
    } catch (err) {
      console.error('Startup data update failed:', err)
    }
    // Catch up a backup missed while the server was asleep
    sendWeeklyBackupIfDue().catch(err => console.error('[backup] check failed:', err))
    // ...and the Monday previous week review email
    sendPreviousWeekPdfsIfDue().catch(err => console.error('[previous-week-pdf] check failed:', err))
    // ...and the Friday schedule emails
    sendScheduleEmailsIfDue().catch(err => console.error('[schedule-emails] check failed:', err))
    // ...and the 7 PM "not sent to Paychex" email
    sendPaychexReminderIfDue().catch(err => console.error('[paychex-reminder] check failed:', err))
  })

// One-time, idempotent: floor-space requests used to identify their owner
// only by name. Link each older request to the single account with exactly
// that name; names matching no account or several are left unlinked (they
// still show on the Final pages, just not in anyone's My Requests).
async function linkItemRequestsToUsers() {
  const names = await ItemRequest.distinct('user', {
    userId: { $exists: false }
  })

  let linked = 0
  const skipped = []

  for (const name of names) {
    const matches = await User.find({ name }).select('_id').limit(2).lean()

    if (matches.length !== 1) {
      skipped.push({ name, accounts: matches.length })
      continue
    }

    const result = await ItemRequest.updateMany(
      { user: name, userId: { $exists: false } },
      { $set: { userId: matches[0]._id } }
    )
    linked += result.modifiedCount
  }

  if (linked || skipped.length) {
    console.log('Floor-space request owner migration:', { linked, skipped })
  }
}

// One-time, idempotent: move users from the old user/admin roles to the
// approval-based role + stores model.
async function migrateUserRoles() {
  const legacyFilter = {
    accessStatus: { $exists: false }
  }

  const admins = await User.updateMany(
    { ...legacyFilter, role: 'admin' },
    {
      $set: {
        stores: [ALL_STORES_VALUE],
        accessStatus: 'approved'
      }
    }
  )

  const others = await User.updateMany(
    { ...legacyFilter, role: { $ne: 'admin' } },
    {
      $set: {
        role: 'none',
        stores: [],
        accessStatus: 'none'
      }
    }
  )

  console.log('User role migration:', {
    adminsMigrated: admins.modifiedCount,
    usersMigrated: others.modifiedCount
  })

  // Accounts from before email verification: approved ones were vetted by
  // an admin and count as verified; everyone else must verify.
  const verified = await User.updateMany(
    { emailVerified: { $exists: false }, accessStatus: 'approved' },
    { $set: { emailVerified: true } }
  )

  const unverified = await User.updateMany(
    { emailVerified: { $exists: false } },
    { $set: { emailVerified: false } }
  )

  console.log('Email verification migration:', {
    markedVerified: verified.modifiedCount,
    markedUnverified: unverified.modifiedCount
  })
}




// ------------------------
// EXPRESS SETUP
// ------------------------

app.set('view engine', 'ejs')

// For embedding data in an inline <script>: <%- safeJson(value) %>.
// Plain JSON.stringify lets a value containing "</script>" end the script
// block early. Escaping < > & (and the two JS line separators) as \uXXXX
// leaves the parsed data identical but gives the HTML parser nothing to act on.
// The separators are built from char codes so no raw ones sit in this file.
const UNSAFE_SCRIPT_CHARS = new RegExp(
  "[<>&" + String.fromCharCode(0x2028, 0x2029) + "]",
  "g"
)

app.locals.safeJson = value =>
  JSON.stringify(value === undefined ? null : value)
    .replace(
      UNSAFE_SCRIPT_CHARS,
      char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')
    )

app.use(express.urlencoded({
  extended: false,
  limit: '2mb'
}));

app.use(express.json({
  limit: '2mb'
}));

// Many routes put request values straight into MongoDB filters. A key
// starting with "$" (e.g. {"month": {"$ne": null}}) would be read as a query
// operator and match far more than intended, so reject any request carrying
// one. No page sends such keys. (mongoose's sanitizeFilter option isn't used
// because it would also neutralize the app's own $lte/$gt queries.)
function findOperatorKey(value) {
  const stack = [value]

  while (stack.length) {
    const current = stack.pop()
    if (!current || typeof current !== 'object') continue

    for (const key of Object.keys(current)) {
      if (key.startsWith('$')) return key
      stack.push(current[key])
    }
  }

  return null
}

app.use((req, res, next) => {
  const key = findOperatorKey(req.body) || findOperatorKey(req.query)

  if (key) {
    console.warn('Rejected request with operator key:', {
      path: req.path,
      key,
      ip: req.ip
    })

    return res.status(400).json({
      error: 'Invalid request data.'
    })
  }

  next()
})

app.use(cookieParser())


const PORT = process.env.PORT || 3301
// The store's current month (Eastern time), not UTC: UTC rolls over to the
// next month a few hours early on the last evening of each month
const currentMonth = () => storeToday().slice(0, 7)

// ------------------------
// JWT HELPERS
// ------------------------

// A login lasts 14 days from the last time it was used: each signed-in
// request renews it (at most once an hour), so someone using the app is
// never signed out partway through. Unused for 14 days, it expires.
const LOGIN_DAYS = 14
const LOGIN_RENEW_AFTER_SECONDS = 60 * 60

function signToken(user) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      // Must match user.tokenVersion; a password reset bumps it,
      // which invalidates every login issued before the reset
      tv: user.tokenVersion || 0
    },
    process.env.JWT_SECRET,
    {
      expiresIn: `${LOGIN_DAYS}d`
    }
  )
}

// The browser login cookie, lasting as long as the token in it
function setLoginCookie(req, res, token) {
  res.cookie('token', token, {
    httpOnly: true,
    // HTTPS-only on the live site even if NODE_ENV isn't set there
    secure: process.env.NODE_ENV === 'production' || req.secure,
    sameSite: 'lax',
    maxAge: LOGIN_DAYS * 24 * 60 * 60 * 1000
  })
}

// After a signed-in request: a cookie login more than an hour old gets a
// fresh 14 days. (A Bearer token is left alone; its client stores it.)
function renewLogin(req, res, token, user) {
  if (!req.cookies || req.cookies.token !== token) return
  const payload = jwt.decode(token)
  const issuedAt = payload && payload.iat
  if (issuedAt && Date.now() / 1000 - issuedAt < LOGIN_RENEW_AFTER_SECONDS) return
  setLoginCookie(req, res, signToken(user))
}

function getTokenFromRequest(req) {
  // Prefer cookie for browser app
  if (req.cookies && req.cookies.token) {
    return req.cookies.token
  }

  // Also allow Bearer token for API testing / future clients
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1]
  }

  return null
}

// Verifies a login token and returns its user, or null if the token is
// invalid, expired, for a deleted user, or from before a password reset.
async function userFromToken(token) {
  // Only accept the algorithm signToken uses
  const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] })
  const user = await User.findById(payload.sub).lean()

  if (!user) return null

  // Tokens issued before tokenVersion existed have no tv; treat as 0
  if ((payload.tv || 0) !== (user.tokenVersion || 0)) return null

  return user
}

// Pages a login may return to afterwards (the schedule link in schedule
// emails): only the employee schedule pages, optionally with ?week=
function safeNextPath(value) {
  const text = String(value || '')
  const match = /^(\/[A-Za-z-]+\/my-schedule)(\?week=\d{4}-\d{2}-\d{2})?$/.exec(text)
  if (!match) return ''
  return Object.values(STORE_PAGES).some(page => page.employeePath === match[1]) ? text : ''
}

const loginRedirect = req => {
  const next = req.method === 'GET' ? safeNextPath(req.originalUrl) : ''
  return next ? `/login?next=${encodeURIComponent(next)}` : '/login'
}

async function requireAuth(req, res, next) {
  try {
    const token = getTokenFromRequest(req)

    if (!token) {
      return res.redirect(loginRedirect(req))
    }

    const user = await userFromToken(token)

    if (!user) {
      res.clearCookie('token')
      return res.redirect(loginRedirect(req))
    }

    req.user = user
    renewLogin(req, res, token, user)
    next()
  } catch (err) {
    res.clearCookie('token')
    return res.redirect(loginRedirect(req))
  }
}

async function requireAuthApi(req, res, next) {
  try {
    const token = getTokenFromRequest(req)

    if (!token) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    const user = await userFromToken(token)

    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    req.user = user
    renewLogin(req, res, token, user)
    next()
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
}

async function requireGuest(req, res, next) {
  try {
    const token = getTokenFromRequest(req)
    if (!token) return next()

    const user = await userFromToken(token)

    if (user) {
      const nextPath = isApproved(user) ? safeNextPath(req.query.next) : ''
      return res.redirect(nextPath || homePathFor(user))
    }

    next()
  } catch {
    next()
  }
}

function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') {
    return next()
  }
  return sendForbiddenPage(res)
}

function requireAdminApi(req, res, next) {
  if (req.user && req.user.role === 'admin') {
    return next()
  }
  return res.status(403).json({ error: 'Forbidden' })
}

// ------------------------
// ROLES & STORES
// ------------------------

// Page URLs per store. Express routing is case-insensitive, so these
// match the existing (inconsistently cased) route definitions.
const STORE_PAGES = {
  Branford: {
    mapId: 'branford',
    mapPath: '/branfordstoremap',
    finalPath: '/branfordstoremap/final',
    schedulePath: '/Branfordstoremap/Schedule',
    employeePath: '/branfordstoremap/my-schedule',
    image: '/Images/CoastalBranford.jpg',
    // Floor-space map: views/maps/<mapSvg>.ejs, page title, drawing width (px)
    mapSvg: 'branford',
    mapTitle: 'Branford Store Map',
    mapMaxWidth: 2800
  },
  Hamden: {
    mapId: 'Hamden',
    mapPath: '/Hamdenstoremap',
    finalPath: '/Hamdenstoremap/final',
    schedulePath: '/hamdenstoremap/schedule',
    employeePath: '/Hamdenstoremap/my-schedule',
    image: '/Images/Amity Hamden.jpg',
    // Floor-space map: views/maps/<mapSvg>.ejs, page title, drawing width (px)
    mapSvg: 'hamden',
    mapTitle: 'Amity Hamden Store Map',
    mapMaxWidth: 1600
  },
  'New Haven': {
    mapId: 'New Haven',
    mapPath: '/New-Havenstoremap',
    finalPath: '/New-Havenstoremap/final',
    schedulePath: '/New-Havenstoremap/Schedule',
    employeePath: '/New-Havenstoremap/my-schedule',
    image: '/Images/Amity New Haven.jpg',
    // Floor-space map: views/maps/<mapSvg>.ejs, page title, drawing width (px)
    mapSvg: 'new-haven',
    mapTitle: 'Amity New Haven Store Map',
    mapMaxWidth: 1800
  },
  'New Milford': {
    mapId: 'New Milford',
    mapPath: '/New-Milfordstoremap',
    finalPath: '/New-Milfordstoremap/final',
    schedulePath: '/New-Milfordstoremap/schedule',
    employeePath: '/New-Milfordstoremap/my-schedule',
    image: '/Images/Classic New Milford.jpg',
    // Floor-space map: views/maps/<mapSvg>.ejs, page title, drawing width (px)
    mapSvg: 'new-milford',
    mapTitle: 'Classic Liquors New Milford Store Map',
    mapMaxWidth: 1600,
    showClassEvent: true
  },
  Stratford: {
    mapId: 'stratford',
    mapPath: '/stratfordstoremap',
    finalPath: '/stratfordstoremap/final',
    schedulePath: '/stratfordstoremap/Schedule',
    employeePath: '/stratfordstoremap/my-schedule',
    image: '/Images/Stratford Townline.jpg',
    // Floor-space map: views/maps/<mapSvg>.ejs, page title, drawing width (px)
    mapSvg: 'stratford',
    mapTitle: 'Townline Stratford Store Map',
    mapMaxWidth: 2000
  }
}

const ROLE_LABELS = {
  none: 'No access',
  employee: 'Employee',
  manager: 'Manager',
  vendor: 'Vendor',
  admin: 'Admin'
}

// map_id values are stored with inconsistent casing ('branford', 'Hamden')
function mapIdToStore(mapId) {
  return getCanonicalStoreName(mapId)
}

function isApproved(user) {
  return Boolean(
    user &&
    user.emailVerified === true &&
    user.accessStatus === 'approved' &&
    user.role &&
    user.role !== 'none'
  )
}

// Concrete list of store names a user covers
function userStores(user) {
  if (!user) return []

  const stores = Array.isArray(user.stores) ? user.stores : []

  if (
    user.role === 'admin' ||
    stores.includes(ALL_STORES_VALUE)
  ) {
    return [...STORE_LIST]
  }

  return stores.filter(store => STORE_LIST.includes(store))
}

function hasAllStores(user) {
  return Boolean(
    user &&
    (
      user.role === 'admin' ||
      (user.stores || []).includes(ALL_STORES_VALUE)
    )
  )
}

function canAccessStore(user, store) {
  return isApproved(user) && userStores(user).includes(store)
}

function canManageStore(user, store) {
  return (
    canAccessStore(user, store) &&
    (user.role === 'admin' || user.role === 'manager')
  )
}

// Only admins approve access requests
function canApprove(approver, role, stores) {
  return isApproved(approver) && approver.role === 'admin'
}

function homePathFor(user) {
  if (user && !user.emailVerified) {
    return '/verify-email'
  }

  if (!isApproved(user)) {
    return '/request-access'
  }

  const stores = userStores(user)

  // Admins and managers always start on the home page, which links to
  // everything they use (store cards, time off, access requests...)
  if (
    user.role === 'admin' ||
    user.role === 'manager' ||
    stores.length !== 1
  ) {
    return '/'
  }

  const pages = STORE_PAGES[stores[0]]

  if (user.role === 'vendor') return pages.mapPath
  if (user.role === 'employee') return pages.employeePath

  return '/'
}

// Index card link for one store. Managers/admins get the map, which
// shows their Final and Schedule buttons.
function storeLinkFor(user, store) {
  const pages = STORE_PAGES[store]

  if (user.role === 'employee') return pages.employeePath
  return pages.mapPath
}

function formatStores(stores) {
  if (!stores || !stores.length) return 'None'
  if (stores.includes(ALL_STORES_VALUE)) return 'All stores'
  return stores.join(', ')
}

function sendForbiddenPage(res, message) {
  return res.status(403).send(
    '<!DOCTYPE html><html><head><title>Forbidden</title>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '</head><body style="font-family:sans-serif;padding:40px;">' +
    '<h1>Access denied</h1>' +
    `<p>${escapeHtml(message || 'Your account does not have access to this page.')}</p>` +
    '<p><a href="/">Go to your home page</a></p>' +
    '</body></html>'
  )
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function requireApproved(req, res, next) {
  if (isApproved(req.user)) {
    return next()
  }
  return res.redirect('/request-access')
}

function requireApprovedApi(req, res, next) {
  if (isApproved(req.user)) {
    return next()
  }
  return res.status(403).json({
    error: 'Your account has not been approved yet.'
  })
}

// Admin always passes
function requireRole(...roles) {
  return (req, res, next) => {
    const role = req.user && req.user.role

    if (role === 'admin' || roles.includes(role)) {
      return next()
    }
    return sendForbiddenPage(res)
  }
}

function requireRoleApi(...roles) {
  return (req, res, next) => {
    const role = req.user && req.user.role

    if (role === 'admin' || roles.includes(role)) {
      return next()
    }
    return res.status(403).json({ error: 'Forbidden' })
  }
}

// For routes that belong to one fixed store
function requireStore(store) {
  return (req, res, next) => {
    if (canAccessStore(req.user, store)) {
      return next()
    }
    return sendForbiddenPage(
      res,
      `Your account does not have access to ${store}.`
    )
  }
}

// For APIs that name a store (or map_id) in the query or body.
// getter(req) returns the raw value; it is canonicalized here and
// stored on req.storeName for the handler.
function requireStoreFromRequest(getter) {
  return (req, res, next) => {
    const store = getCanonicalStoreName(getter(req))

    if (!store) {
      return res.status(400).json({
        success: false,
        error: 'A valid store is required.'
      })
    }

    if (!canAccessStore(req.user, store)) {
      return res.status(403).json({
        success: false,
        error: `Your account does not have access to ${store}.`
      })
    }

    req.storeName = store
    next()
  }
}

const storeFromQueryOrBody = req =>
  (req.query && req.query.store) ||
  (req.body && req.body.store)

const storeFromMapId = req =>
  mapIdToStore(
    (req.query && (req.query.map || req.query.map_id)) ||
    (req.body && (req.body.map || req.body.map_id))
  )

// Floor-space request APIs identify the store by map id
const floorSpaceApi = (...roles) => [
  ...approvedApi,
  requireRoleApi(...roles),
  requireStoreFromRequest(storeFromMapId)
]

// Loads an ItemRequest by body.request_id and checks the user can
// manage its store. Sets req.itemRequest.
async function requireItemRequestStore(req, res, next) {
  try {
    const requestId = req.body && req.body.request_id

    if (!requestId || !mongoose.isValidObjectId(requestId)) {
      return res.status(400).json({ error: 'request_id is required' })
    }

    const itemRequest = await ItemRequest.findById(requestId).lean()

    if (!itemRequest) {
      return res.status(404).json({ error: 'Request not found' })
    }

    if (!canManageStore(req.user, mapIdToStore(itemRequest.map_id))) {
      return res.status(403).json({ error: 'Forbidden' })
    }

    req.itemRequest = itemRequest
    next()
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}

// For /:id routes: loads the document and checks the user manages its store
function requireDocStore(Model) {
  return async (req, res, next) => {
    try {
      const id = String(req.params.id || '').trim()

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid ID.'
        })
      }

      const doc = await Model.findById(id).select('store').lean()

      if (!doc) {
        return res.status(404).json({
          success: false,
          error: 'Record not found.'
        })
      }

      if (!canManageStore(req.user, getCanonicalStoreName(doc.store))) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden'
        })
      }

      next()
    } catch (err) {
      console.error(err)
      res.status(500).json({ success: false, error: err.message })
    }
  }
}

// Page guards: logged in + approved (+ role)
const approvedPage = [requireAuth, requireApproved]
const adminPage = [...approvedPage, requireAdmin]
const managerPage = store => [
  ...approvedPage,
  requireRole('manager'),
  requireStore(store)
]
const approvedApi = [requireAuthApi, requireApprovedApi]
const managerApi = [...approvedApi, requireRoleApi('manager')]
// Assigning or voiding attendance points is admin-only; managers recommend
const adminApi = [...approvedApi, requireAdminApi]

// ACCESS_REQUEST_NOTIFY_TO (comma-separated) overrides the approver list,
// e.g. to keep daily email volume down. Unset it to email approvers.
function getAccessRequestNotifyOverride() {
  return String(process.env.ACCESS_REQUEST_NOTIFY_TO || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
}

async function notifyApprovers(user) {
  const request = user.accessRequest || {}
  const requestedStores = request.stores || []

  const override = getAccessRequestNotifyOverride()

  const recipients = override.length
    ? override
    : await findApproverEmails(request, requestedStores)

  if (!recipients.length) {
    console.warn('No approvers to notify for access request:', user.email)
    return
  }

  const baseUrl = getAppBaseUrl()
  const link = `${baseUrl}/access-requests`
  const summary =
    `${user.name} (${user.email}) requested ` +
    `${ROLE_LABELS[request.role] || request.role} access for ` +
    `${formatStores(requestedStores)}.`

  await sendEmail({
    to: recipients,
    subject: 'New access request',
    text:
      `${summary}\n\n` +
      (request.note ? `Note: ${request.note}\n\n` : '') +
      `Review it here: ${link}`,
    html:
      `<p>${escapeHtml(summary)}</p>` +
      (request.note ? `<p>Note: ${escapeHtml(request.note)}</p>` : '') +
      `<p><a href="${escapeHtml(link)}">Review access requests</a></p>`
  })
}

// Admins hear about every access request (only admins approve them)
async function findApproverEmails(request, requestedStores) {
  const approvers = await User.find({
    accessStatus: 'approved',
    role: 'admin'
  }).lean()

  return approvers.map(approver => approver.email)
}

// "Your email is confirmed", with what happens next for their access
async function sendVerifiedEmail(user) {
  const loginLink = `${getAppBaseUrl()}/login`
  const next = user.accessStatus === 'approved'
    ? 'You can log in now.'
    : user.accessStatus === 'pending'
      ? 'Your access request is waiting for an admin. You will get another email when it is approved.'
      : 'Log in to request access to your store.'

  await sendUserEmail({
    to: user.email,
    name: user.name,
    type: 'verified',
    link: loginLink,
    subject: 'Your email is confirmed',
    text:
      `Hi ${user.name},\n\n` +
      `Your email address for the Delaney App is confirmed. ${next}\n\n` +
      loginLink,
    html:
      `<p>Hi ${escapeHtml(user.name)},</p>` +
      `<p>Your email address for the Delaney App is confirmed. ${escapeHtml(next)}</p>` +
      `<p><a href="${escapeHtml(loginLink)}">Log in</a></p>`
  })
}

async function notifyRequester(user, decision, reason) {
  const baseUrl = getAppBaseUrl()
  const approved = decision === 'approved'

  const summary = approved
    ? `Your access request was approved. You now have ` +
      `${ROLE_LABELS[user.role] || user.role} access for ` +
      `${formatStores(user.stores)}.`
    : 'Your access request was denied.' +
      (reason ? ` Reason: ${reason}` : '')

  await sendUserEmail({
    to: user.email,
    name: user.name,
    type: approved ? 'access-approved' : 'access-denied',
    link: `${baseUrl}/login`,
    subject: approved
      ? 'Your access request was approved'
      : 'Your access request was denied',
    text: `${summary}\n\n${baseUrl}/login`,
    html:
      `<p>${escapeHtml(summary)}</p>` +
      `<p><a href="${escapeHtml(baseUrl)}/login">Log in</a></p>`
  })
}

function getAppBaseUrl() {
  return String(
    process.env.APP_BASE_URL || `http://localhost:${PORT}`
  ).replace(/\/+$/, '')
}

// ------------------------
// AUTH ROUTES
// ------------------------

app.get('/login', requireGuest, (req, res) => {
  res.render('login.ejs', {
    error: null,
    next: safeNextPath(req.query.next),
    notice: req.query.registered
      ? 'Account created. We sent a link to your email to confirm it. ' +
        'Log in to resend it if needed.'
      : null
  })
})



app.post(
  '/api/attendance-point-recommendations',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const {
        store,
        employeeNumber,
        employeeName,
        infractionDate,
        infractionType,
        recommendedPoints,
        managerComment,
        sourceExceptionId
      } = req.body;

      const cleanStore =
        getCanonicalStoreName(store);

      const cleanEmployeeNumber = String(
        employeeNumber || ''
      ).trim();

      const cleanEmployeeName = String(
        employeeName || ''
      ).trim();

      const cleanInfractionType = String(
        infractionType || ''
      ).trim();

      const cleanComment = String(
        managerComment || ''
      ).trim();

      const cleanSourceExceptionId = String(
        sourceExceptionId || ''
      ).trim();

      const numericPoints =
        Number(recommendedPoints);

      const parsedInfractionDate =
        new Date(infractionDate);

      if (!cleanStore) {
        return res.status(400).json({
          success: false,
          error: 'A valid store is required.'
        });
      }

      if (!cleanEmployeeNumber) {
        return res.status(400).json({
          success: false,
          error:
            'Employee number is required.'
        });
      }

      if (!cleanEmployeeName) {
        return res.status(400).json({
          success: false,
          error:
            'Employee name is required.'
        });
      }

      if (
        Number.isNaN(
          parsedInfractionDate.getTime()
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'A valid infraction date is required.'
        });
      }

      if (
        !Number.isInteger(numericPoints)
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Recommended points must be a whole number.'
        });
      }

      const pointValidation =
        validateAttendancePointValue(
          cleanInfractionType,
          numericPoints
        );

      if (!pointValidation.valid) {
        return res.status(400).json({
          success: false,
          error:
            pointValidation.error
        });
      }

      if (!cleanComment) {
        return res.status(400).json({
          success: false,
          error:
            'A manager explanation is required.'
        });
      }

      if (!cleanSourceExceptionId) {
        return res.status(400).json({
          success: false,
          error:
            'The attendance exception ID is required.'
        });
      }

      const settings =
        await ScheduleSettings.findOne({
          store: cleanStore
        }).lean();

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found.'
        });
      }

      const roster =
        buildExcelEmployeeRoster(settings);

      const rosterEmployee =
        roster.find(employee =>
          employee.employeeNumber ===
          cleanEmployeeNumber
        );

      if (!rosterEmployee) {
        return res.status(400).json({
          success: false,
          error:
            'The employee number does not belong to the selected store.'
        });
      }

      if (
        rosterEmployee.employeeName
          .trim()
          .toLowerCase() !==
        cleanEmployeeName
          .trim()
          .toLowerCase()
      ) {
        return res.status(400).json({
          success: false,
          error:
            'The supplied employee name does not match the employee number.'
        });
      }

      const existingRecommendation =
  await AttendancePointRecommendation.findOne({
    store: cleanStore,
    sourceExceptionId:
      cleanSourceExceptionId
  }).lean();

if (
  existingRecommendation?.assigned === true
) {
  return res.status(409).json({
    success: false,
    code:
      'RECOMMENDATION_ALREADY_ASSIGNED',
    error:
      'This recommendation has already been ' +
      'assigned and can no longer be changed.'
  });
}

      const recommendation =
        await AttendancePointRecommendation.findOneAndUpdate(
          {
            store: cleanStore,
            sourceExceptionId:
              cleanSourceExceptionId,
              assigned: false
          },
          {
            $set: {
              employeeNumber:
                cleanEmployeeNumber,

              employeeName:
                rosterEmployee.employeeName,

              infractionDate:
                parsedInfractionDate,

              infractionType:
                cleanInfractionType,

              recommendedPoints:
                numericPoints,

              managerComment:
                cleanComment,

              recommendedByUserId:
                req.user._id,

              recommendedByName:
                req.user.name
            },

            $setOnInsert: {
              store:
                cleanStore,

              sourceExceptionId:
                cleanSourceExceptionId,

              assigned:
                false
            }
          },
          {
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true
          }
        ).lean();

      return res.json({
        success: true,

        message:
          'Recommendation saved.',

        recommendation
      });

    } catch (err) {

      console.error(
        'Attendance recommendation error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Recommendation could not be saved.'
      });
    }
  }
);

app.get(
  '/api/attendance-point-recommendations',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {

      const store =
        getCanonicalStoreName(
          req.query.store
        );

      if (!store) {
        return res.status(400).json({
          success: false,
          error:
            'A valid store is required.'
        });
      }

      const includeAll =
        String(
          req.query.includeAll || ''
        ).toLowerCase() === 'true';

      const employeeNumber =
        String(
          req.query.employeeNumber || ''
        ).trim();

      const filter = {
        store
      };

      if (employeeNumber) {
        filter.employeeNumber =
          employeeNumber;
      }

      if (!includeAll) {

        const oneYearAgo =
          new Date();

        oneYearAgo.setFullYear(
          oneYearAgo.getFullYear() - 1
        );

        filter.infractionDate = {
          $gte: oneYearAgo
        };
      }

      const recommendations =
        await AttendancePointRecommendation
          .find(filter)
          .sort({
            infractionDate: -1,
            updatedAt: -1
          })
          .lean();

      return res.json({
        success: true,
        recommendations
      });

    } catch (err) {

      console.error(
        'Recommendation retrieval error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Recommendations could not be loaded.'
      });
    }
  }
);

app.post(
  '/api/attendance-point-recommendations/:id/mark-assigned',
  ...adminApi,
  requireDocStore(AttendancePointRecommendation),
  async (req, res) => {
    try {

      const recommendationId = String(
        req.params.id || ''
      ).trim();

      const pointRecordId = String(
        req.body.pointRecordId || ''
      ).trim();

      if (
        !mongoose.Types.ObjectId.isValid(
          recommendationId
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Invalid recommendation ID.'
        });
      }

      if (
        !mongoose.Types.ObjectId.isValid(
          pointRecordId
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Invalid attendance point ID.'
        });
      }

      const pointRecord =
        await AttendancePoint.findById(
          pointRecordId
        ).lean();

      if (!pointRecord) {
        return res.status(404).json({
          success: false,
          error:
            'The attendance point record was not found.'
        });
      }

      const recommendation =
        await AttendancePointRecommendation.findOneAndUpdate(
          {
            _id: recommendationId,

            store:
              pointRecord.store,

            sourceExceptionId:
              pointRecord.sourceExceptionId
          },
          {
            $set: {
              assigned: true,

              assignedAt:
                new Date(),

              assignedPointRecordId:
                pointRecord._id
            }
          },
          {
            returnDocument: 'after',
            runValidators: true
          }
        ).lean();

      if (!recommendation) {
        return res.status(404).json({
          success: false,
          error:
            'The matching recommendation was not found.'
        });
      }

      return res.json({
        success: true,

        message:
          'Recommendation marked as assigned.',

        recommendation
      });

    } catch (err) {

      console.error(
        'Recommendation completion error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'The recommendation could not be marked assigned.'
      });

    }
  }
);

app.get(
  '/api/attendance-points-summary',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store =
        getCanonicalStoreName(
          req.query.store
        );

      if (!store) {
        return res.status(400).json({
          success: false,
          error:
            'A valid store is required.'
        });
      }

      /*
       * Load the current Build Schedule roster.
       */
      const settings =
        await ScheduleSettings.findOne({
          store
        }).lean();

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found.'
        });
      }

      /*
       * This helper builds the roster from:
       *
       * settings.managers
       * settings.associates
       * settings.cashiers
       * settings.buildEmployeeIdentifiers
       *
       * Employees without an employee number are
       * excluded by buildExcelEmployeeRoster().
       */
      const roster =
        buildExcelEmployeeRoster(
          settings
        );

      /*
       * Initialize the summary with every current
       * Build Schedule employee, including employees
       * who currently have zero points.
       */
      const employeeSummary = {};

      for (const employee of roster) {
        employeeSummary[
          employee.employeeNumber
        ] = {
          employeeNumber:
            employee.employeeNumber,

          employeeName:
            employee.employeeName,

          role:
            employee.role,

          totalPoints: 0,

          infractions: []
        };
      }

      /*
       * Build employee-number filtering from the
       * current Build Schedule roster.
       */
      const activeEmployeeNumbers =
        roster.map(employee =>
          employee.employeeNumber
        );

      /*
       * Calculate the exact rolling 365-day cutoff.
       */
      const cutoffDate =
        new Date();

      cutoffDate.setDate(
        cutoffDate.getDate() - 365
      );

      /*
       * Only query:
       *
       * 1. This store
       * 2. Non-voided point records
       * 3. Current Build Schedule employees
       * 4. Infractions from the last 365 days
       */
      const pointRecords =
        activeEmployeeNumbers.length > 0
          ? await AttendancePoint.find({
              store,

              voided: false,

              employeeNumber: {
                $in:
                  activeEmployeeNumbers
              },

              infractionDate: {
                $gte:
                  cutoffDate
              }
            })
              .sort({
                employeeName: 1,
                infractionDate: -1
              })
              .lean()
          : [];

      /*
       * Add each point record to its matching
       * Build Schedule employee.
       */
      for (const record of pointRecords) {
        const employee =
          employeeSummary[
            record.employeeNumber
          ];

        /*
         * This guard prevents records belonging to
         * removed employees from appearing.
         */
        if (!employee) {
          continue;
        }

        const pointValue =
          Number(record.points || 0);

        employee.totalPoints +=
          pointValue;

        employee.infractions.push({
          id:
            record._id,

          infractionDate:
            record.infractionDate,

          infractionType:
            record.infractionType,

          points:
            pointValue,

          managerComment:
            record.managerComment || '',

          assignedByName:
            record.assignedByName || '',

          assignedAt:
            record.createdAt || null,

          scheduledShift:
            record.scheduledShift || '',

          actualShift:
            record.actualShift || '',

          lateMinutes:
            Number(
              record.lateMinutes || 0
            ),

          earlyMinutes:
            Number(
              record.earlyMinutes || 0
            )
        });
      }

      /*
       * Employees with the most points appear first.
       * Equal point totals are sorted by employee name.
       */
      const employees =
        Object.values(
          employeeSummary
        ).sort(
          (first, second) => {
            if (
              second.totalPoints !==
              first.totalPoints
            ) {
              return (
                second.totalPoints -
                first.totalPoints
              );
            }

            return first.employeeName
              .localeCompare(
                second.employeeName
              );
          }
        );

      return res.json({
        success: true,

        store,

        cutoffDate:
          cutoffDate.toISOString(),

        employeeCount:
          employees.length,

        employees
      });
    } catch (err) {
      console.error(
        'Attendance point summary error:',
        err
      );

      return res.status(500).json({
        success: false,

        error:
          err.message ||
          'Attendance point history could not be loaded.'
      });
    }
  }
);


app.post(
  '/api/attendance-points/:id/void',
  ...adminApi,
  requireDocStore(AttendancePoint),
  async (req, res) => {
    try {
      const pointId = String(
        req.params.id || ''
      ).trim();

      const reason = String(
        req.body.reason || ''
      ).trim();

      if (
        !mongoose.Types.ObjectId.isValid(
          pointId
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Invalid attendance point ID.'
        });
      }

      if (!reason) {
        return res.status(400).json({
          success: false,
          error:
            'A reason is required to void points.'
        });
      }

      const pointRecord =
        await AttendancePoint.findOneAndUpdate(
          {
            _id: pointId,
            voided: false
          },
          {
            $set: {
              voided: true,
              voidedAt: new Date(),
              voidedByName:
                req.user.name,
              voidReason:
                reason
            }
          },
          {
            returnDocument: 'after',
            runValidators: true
          }
        ).lean();

      if (!pointRecord) {
        return res.status(404).json({
          success: false,
          error:
            'The active point record was not found.'
        });
      }

      return res.json({
        success: true,
        pointRecord
      });
    } catch (err) {
      console.error(
        'Attendance point void error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'The point record could not be voided.'
      });
    }
  }
);


app.post('/login', requireGuest, async (req, res) => {
  try {
    const { email, password } = req.body

    const { user, error } = await attemptLogin(email, password, req.ip)
    const nextPath = safeNextPath(req.body.next)
    if (!user) {
      return res.status(error.status).render('login.ejs', { error: error.message, next: nextPath })
    }

    setLoginCookie(req, res, signToken(user))

    // Back to the schedule page they were sent to (schedule emails), once
    // their account is fully set up
    res.redirect((isApproved(user) && nextPath) || homePathFor(user))
  } catch (err) {
    console.error(err)
    res.status(500).send('Login failed')
  }
})

// Case-insensitive so older accounts saved with mixed-case emails still match
function findUserByEmail(email) {
  return User.findOne({
    email: String(email || '').trim()
  }).collation({ locale: 'en', strength: 2 })
}

// ------------------------
// RATE LIMITS
// ------------------------

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

// 5 failed logins lock the account for 5 minutes; each further failure
// after a lockout doubles it, up to 24 hours.
const LOGIN_MAX_ATTEMPTS = 5
const LOGIN_BASE_LOCKOUT_MS = 5 * MINUTE_MS
const LOGIN_MAX_LOCKOUT_MS = 24 * HOUR_MS

const RESET_EMAIL_INTERVAL_MS = HOUR_MS
const ACCESS_REQUEST_INTERVAL_MS = 6 * HOUR_MS
const VERIFY_EMAIL_INTERVAL_MS = 15 * MINUTE_MS
const VERIFY_LINK_LIFETIME_MS = 24 * HOUR_MS

// Per client IP, across all accounts: 20 failed logins within 15 minutes
// blocks that IP from logging in for 30 minutes. Employees at one store
// share an internet connection, so their typos count together.
const IP_MAX_FAILED_LOGINS = 20
const IP_FAILED_LOGIN_WINDOW_MS = 15 * MINUTE_MS
const IP_BLOCK_MS = 30 * MINUTE_MS

// Sign-up attempts per client IP. Every attempt counts (not just successful
// ones) so "Email already registered" can't be used to probe many addresses.
const REGISTER_MAX_PER_IP = 10
const REGISTER_WINDOW_MS = HOUR_MS

// Fixed-window counter for one action per IP, e.g. key "register:1.2.3.4".
// Counts the attempt atomically and returns { allowed, waitMs }.
async function claimIpQuota(key, max, windowMs) {
  const now = new Date()
  const windowExpired = {
    $or: [
      { $eq: [{ $ifNull: ['$windowStart', null] }, null] },
      { $lte: ['$windowStart', new Date(now.getTime() - windowMs)] }
    ]
  }

  const doc = await LoginThrottle.collection.findOneAndUpdate(
    { _id: key },
    [
      {
        $set: {
          count: {
            $cond: [windowExpired, 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }]
          },
          windowStart: {
            $cond: [windowExpired, now, '$windowStart']
          }
        }
      },
      {
        $set: {
          expireAt: { $add: ['$windowStart', windowMs] }
        }
      }
    ],
    { upsert: true, returnDocument: 'after' }
  )

  if (doc.count <= max) return { allowed: true, waitMs: 0 }

  return {
    allowed: false,
    waitMs: Math.max(0, new Date(doc.windowStart).getTime() + windowMs - now.getTime())
  }
}

function ipBlockedError(blockedUntil) {
  return {
    status: 429,
    message:
      'Too many failed login attempts from your network. Try again in ' +
      `${formatWait(new Date(blockedUntil) - Date.now())}.`
  }
}

// Counts one login attempt for this IP *before* the password is checked,
// setting the block in the same atomic update when the limit is reached.
// Returns { blockedUntil } if the IP was already blocked, or
// { reachedLimitUntil } if this attempt started a block (it still gets
// checked, so a correct password on it succeeds and lifts the block).
async function countIpLoginAttempt(ip) {
  const now = new Date()
  const windowExpired = {
    $or: [
      { $eq: [{ $ifNull: ['$windowStart', null] }, null] },
      { $lt: ['$windowStart', new Date(now.getTime() - IP_FAILED_LOGIN_WINDOW_MS)] }
    ]
  }

  try {
    const counted = await LoginThrottle.collection.findOneAndUpdate(
      {
        _id: ip,
        $or: [
          { blockedUntil: null },
          { blockedUntil: { $lte: now } }
        ]
      },
      [
        {
          $set: {
            count: {
              $cond: [windowExpired, 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }]
            },
            windowStart: {
              $cond: [windowExpired, now, '$windowStart']
            }
          }
        },
        {
          $set: {
            blockedUntil: {
              $cond: [
                { $gte: ['$count', IP_MAX_FAILED_LOGINS] },
                new Date(now.getTime() + IP_BLOCK_MS),
                null
              ]
            },
            expireAt: new Date(now.getTime() + IP_FAILED_LOGIN_WINDOW_MS + IP_BLOCK_MS)
          }
        }
      ],
      { upsert: true, returnDocument: 'after' }
    )

    return counted && counted.blockedUntil
      ? { reachedLimitUntil: counted.blockedUntil }
      : {}
  } catch (err) {
    // Filter didn't match because the IP is blocked, so the upsert tried to
    // insert a second document with the same _id
    if (err && err.code === 11000) {
      const current = await LoginThrottle.findById(ip).lean()
      return { blockedUntil: (current && current.blockedUntil) || now }
    }
    throw err
  }
}

// A successful login gives back the attempt it was charged
async function refundIpLoginAttempt(ip) {
  await LoginThrottle.collection.updateOne(
    { _id: ip },
    [
      { $set: { count: { $max: [0, { $subtract: [{ $ifNull: ['$count', 0] }, 1] }] } } },
      {
        $set: {
          blockedUntil: {
            $cond: [
              { $lt: ['$count', IP_MAX_FAILED_LOGINS] },
              null,
              '$blockedUntil'
            ]
          }
        }
      }
    ]
  )
}

function formatWait(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / MINUTE_MS))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

  if (!hours) return plural(minutes, 'minute')
  if (!minutes) return plural(hours, 'hour')
  return `${plural(hours, 'hour')} ${plural(minutes, 'minute')}`
}

function lockedOutError(lockoutUntil) {
  return {
    status: 429,
    message:
      'Too many failed login attempts. Try again in ' +
      `${formatWait(new Date(lockoutUntil) - Date.now())}, ` +
      'or reset your password.'
  }
}

// Returns { user } on success or { error: { status, message } }.
//
// Each attempt is counted in one atomic update *before* the password is
// checked, and the attempt that reaches the limit sets the lockout in that
// same update. Many simultaneous guesses therefore can't slip past the limit.
//
// The client IP is limited first, across all accounts, so guessing one
// password against many accounts is also capped.
async function attemptLogin(email, password, ip) {
  const invalid = {
    error: { status: 401, message: 'Invalid credentials' }
  }

  const clientIp = String(ip || 'unknown')
  const ipCheck = await countIpLoginAttempt(clientIp)

  if (ipCheck.blockedUntil) {
    console.warn('Login blocked for IP:', clientIp)
    return { error: ipBlockedError(ipCheck.blockedUntil) }
  }

  // Any failure on the attempt that started an IP block reports the block
  const fail = result => {
    if (!ipCheck.reachedLimitUntil) return result

    console.warn('IP login block started:', clientIp)
    return { error: ipBlockedError(ipCheck.reachedLimitUntil) }
  }

  const user = await findUserByEmail(email)
  if (!user) return fail(invalid)

  const now = new Date()
  const attemptsExpr = {
    $add: [{ $ifNull: ['$failedLoginAttempts', 0] }, 1]
  }

  const counted = await User.collection.findOneAndUpdate(
    {
      _id: user._id,
      $or: [
        { lockoutUntil: null },
        { lockoutUntil: { $lte: now } }
      ]
    },
    [
      { $set: { failedLoginAttempts: attemptsExpr } },
      {
        $set: {
          lockoutUntil: {
            $cond: [
              { $gte: ['$failedLoginAttempts', LOGIN_MAX_ATTEMPTS] },
              {
                $add: [
                  now,
                  {
                    $min: [
                      LOGIN_MAX_LOCKOUT_MS,
                      {
                        $multiply: [
                          LOGIN_BASE_LOCKOUT_MS,
                          {
                            $pow: [
                              2,
                              {
                                // Cap the exponent; 2^20 x 5 min is already
                                // far past the 24-hour cap
                                $min: [
                                  20,
                                  { $subtract: ['$failedLoginAttempts', LOGIN_MAX_ATTEMPTS] }
                                ]
                              }
                            ]
                          }
                        ]
                      }
                    ]
                  }
                ]
              },
              null
            ]
          }
        }
      }
    ],
    { returnDocument: 'after' }
  )

  // Filter didn't match: the account is currently locked
  if (!counted) {
    const current = await User.findById(user._id)
      .select('lockoutUntil')
      .lean()

    return fail({
      error: lockedOutError(current && current.lockoutUntil || now)
    })
  }

  // Accounts restored from a backup have no password (backups leave them
  // out) until "Forgot password" sets one: treat that as a wrong password
  const ok = user.password
    ? await bcrypt.compare(String(password || ''), user.password)
    : false

  if (ok) {
    await User.updateOne(
      { _id: user._id },
      { $set: { failedLoginAttempts: 0, lockoutUntil: null } }
    )
    await refundIpLoginAttempt(clientIp)
    return { user }
  }

  if (counted.lockoutUntil) {
    console.warn('Login lockout:', {
      email: user.email,
      failedLoginAttempts: counted.failedLoginAttempts,
      lockoutUntil: counted.lockoutUntil
    })

    return fail({ error: lockedOutError(counted.lockoutUntil) })
  }

  return fail(invalid)
}



app.post(
  '/api/attendance-points',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const {
        store,
        employeeNumber,
        employeeName,
        infractionDate,
        infractionType,
        points,
        scheduledShift,
        actualShift,
        lateMinutes,
        earlyMinutes,
        managerComment,
        sourceExceptionId
      } = req.body;

      const cleanStore =
        getCanonicalStoreName(store);

      const cleanEmployeeNumber = String(
        employeeNumber || ''
      ).trim();

      const cleanEmployeeName = String(
        employeeName || ''
      ).trim();

      const cleanInfractionType = String(
        infractionType || ''
      ).trim();

      const cleanComment = String(
        managerComment || ''
      ).trim();

      const cleanSourceExceptionId = String(
        sourceExceptionId || ''
      ).trim();

      const numericPoints =
        Number(points);

      const parsedInfractionDate =
        new Date(infractionDate);

      if (!cleanStore) {
        return res.status(400).json({
          success: false,
          error: 'A valid store is required.'
        });
      }

      if (!cleanEmployeeNumber) {
        return res.status(400).json({
          success: false,
          error:
            'Employee number is required.'
        });
      }

      if (!cleanEmployeeName) {
        return res.status(400).json({
          success: false,
          error:
            'Employee name is required.'
        });
      }

      if (
        Number.isNaN(
          parsedInfractionDate.getTime()
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'A valid infraction date is required.'
        });
      }

      if (
        !Number.isInteger(numericPoints)
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Points must be a whole number.'
        });
      }

      const pointValidation =
        validateAttendancePointValue(
          cleanInfractionType,
          numericPoints
        );

      if (!pointValidation.valid) {
        return res.status(400).json({
          success: false,
          error:
            pointValidation.error
        });
      }

      if (!cleanComment) {
        return res.status(400).json({
          success: false,
          error:
            'A manager comment is required ' +
            'before points can be assigned.'
        });
      }

      if (!cleanSourceExceptionId) {
        return res.status(400).json({
          success: false,
          error:
            'The attendance exception ID is required.'
        });
      }

      const settings =
        await ScheduleSettings.findOne({
          store: cleanStore
        }).lean();

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found.'
        });
      }

      const roster =
        buildExcelEmployeeRoster(settings);

      const rosterEmployee =
        roster.find(employee =>
          employee.employeeNumber ===
          cleanEmployeeNumber
        );

      if (!rosterEmployee) {
        return res.status(400).json({
          success: false,
          error:
            'The employee number does not belong ' +
            'to the selected store.'
        });
      }

      if (
        rosterEmployee.employeeName
          .trim()
          .toLowerCase() !==
        cleanEmployeeName
          .trim()
          .toLowerCase()
      ) {
        return res.status(400).json({
          success: false,
          error:
            'The supplied employee name does not ' +
            'match the employee number.'
        });
      }

      const existingPoint =
        await AttendancePoint.findOne({
          store: cleanStore,
          sourceExceptionId:
            cleanSourceExceptionId,
          voided: false
        }).lean();

      if (existingPoint) {
        return res.status(409).json({
          success: false,
          code: 'POINTS_ALREADY_ASSIGNED',
          error:
            'Points have already been assigned ' +
            'for this attendance exception.',
          pointRecord: existingPoint
        });
      }

      const pointRecord =
        await AttendancePoint.create({
          store: cleanStore,

          employeeNumber:
            cleanEmployeeNumber,

          employeeName:
            rosterEmployee.employeeName,

          infractionDate:
            parsedInfractionDate,

          infractionType:
            cleanInfractionType,

          points:
            numericPoints,

          scheduledShift: String(
            scheduledShift || ''
          ).trim(),

          actualShift: String(
            actualShift || ''
          ).trim(),

          lateMinutes: Math.max(
            0,
            Number(lateMinutes || 0)
          ),

          earlyMinutes: Math.max(
            0,
            Number(earlyMinutes || 0)
          ),

          managerComment:
            cleanComment,

          assignedByUserId:
            req.user._id,

          assignedByName:
            req.user.name,

          assignedByEmail:
            req.user.email || '',

          sourceExceptionId:
            cleanSourceExceptionId
        });

      return res.status(201).json({
        success: true,
        message:
          `${numericPoints} point(s) assigned ` +
          `to ${rosterEmployee.employeeName}.`,
        pointRecord:
          pointRecord.toObject()
      });
    } catch (err) {
      console.error(
        'Attendance point assignment error:',
        err
      );

      if (err?.code === 11000) {
        return res.status(409).json({
          success: false,
          code: 'POINTS_ALREADY_ASSIGNED',
          error:
            'Points have already been assigned ' +
            'for this attendance exception.'
        });
      }

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Attendance points could not be assigned.'
      });
    }
  }
);

app.post(
  '/api/overtime-reviews',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const {
        store,
        employeeNumber,
        employeeName,
        workDate,
        dayLabel,
        scheduledShift,
        actualShift,
        scheduledHours,
        actualHours,
        overtimeHours,
        explanation,
        sourceExceptionId
      } = req.body;

      const cleanStore =
        getCanonicalStoreName(store);

      const cleanEmployeeNumber = String(
        employeeNumber || ''
      ).trim();

      const cleanEmployeeName = String(
        employeeName || ''
      ).trim();

      const cleanDayLabel = String(
        dayLabel || ''
      ).trim();

      const cleanExplanation = String(
        explanation || ''
      ).trim();

      const cleanSourceExceptionId = String(
        sourceExceptionId || ''
      ).trim();

      const parsedWorkDate =
        new Date(workDate);

      const numericScheduledHours =
        Number(scheduledHours);

      const numericActualHours =
        Number(actualHours);

      const numericOvertimeHours =
        Number(overtimeHours);

      if (!cleanStore) {
        return res.status(400).json({
          success: false,
          error:
            'A valid store is required.'
        });
      }

      if (!cleanEmployeeNumber) {
        return res.status(400).json({
          success: false,
          error:
            'Employee number is required.'
        });
      }

      if (!cleanEmployeeName) {
        return res.status(400).json({
          success: false,
          error:
            'Employee name is required.'
        });
      }

      if (
        Number.isNaN(
          parsedWorkDate.getTime()
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'A valid overtime date is required.'
        });
      }

      if (!cleanDayLabel) {
        return res.status(400).json({
          success: false,
          error:
            'The overtime day is required.'
        });
      }

      if (!cleanExplanation) {
        return res.status(400).json({
          success: false,
          error:
            'A manager overtime explanation is required.'
        });
      }

      if (
        cleanExplanation.length > 2000
      ) {
        return res.status(400).json({
          success: false,
          error:
            'The overtime explanation cannot exceed ' +
            '2,000 characters.'
        });
      }

      if (!cleanSourceExceptionId) {
        return res.status(400).json({
          success: false,
          error:
            'The overtime exception ID is required.'
        });
      }

      if (
        !Number.isFinite(
          numericScheduledHours
        ) ||
        numericScheduledHours < 0
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Scheduled hours must be a valid ' +
            'nonnegative number.'
        });
      }

      if (
        !Number.isFinite(
          numericActualHours
        ) ||
        numericActualHours < 0
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Actual hours must be a valid ' +
            'nonnegative number.'
        });
      }

      // Unscheduled shifts (worked a day with no scheduled shift) use the
      // same explanation record; any amount of time worked needs one
      const isUnscheduledShift =
        cleanSourceExceptionId.split(':')[1] === 'unscheduled';

      if (
        !Number.isFinite(
          numericOvertimeHours
        ) ||
        (isUnscheduledShift
          ? numericOvertimeHours <= 0
          : numericOvertimeHours < 0.5)
      ) {
        return res.status(400).json({
          success: false,
          error: isUnscheduledShift
            ? 'The unscheduled shift has no hours worked.'
            : 'The overtime amount must be at least 0.50 hours.'
        });
      }

      const settings =
        await ScheduleSettings.findOne({
          store: cleanStore
        }).lean();

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found.'
        });
      }

      const roster =
        buildExcelEmployeeRoster(settings);

      const rosterEmployee =
        roster.find(employee =>
          employee.employeeNumber ===
          cleanEmployeeNumber
        );

      if (!rosterEmployee) {
        return res.status(400).json({
          success: false,
          error:
            'The employee number does not belong ' +
            'to the selected store.'
        });
      }

      if (
        rosterEmployee.employeeName
          .trim()
          .toLowerCase() !==
        cleanEmployeeName
          .trim()
          .toLowerCase()
      ) {
        return res.status(400).json({
          success: false,
          error:
            'The employee name does not match ' +
            'the employee number.'
        });
      }

      const review =
        await AttendanceOvertimeReview.findOneAndUpdate(
          {
            store: cleanStore,
            sourceExceptionId:
              cleanSourceExceptionId,
            voided: false
          },
          {
            $set: {
              employeeNumber:
                cleanEmployeeNumber,

              employeeName:
                rosterEmployee.employeeName,

              workDate:
                parsedWorkDate,

              dayLabel:
                cleanDayLabel,

              scheduledShift: String(
                scheduledShift || ''
              ).trim(),

              actualShift: String(
                actualShift || ''
              ).trim(),

              scheduledHours:
                numericScheduledHours,

              actualHours:
                numericActualHours,

              overtimeHours:
                numericOvertimeHours,

              explanation:
                cleanExplanation,

              reviewedByUserId:
                req.user._id,

              reviewedByName:
                req.user.name,

              reviewedByEmail:
                req.user.email || ''
            },

            $setOnInsert: {
              store:
                cleanStore,

              sourceExceptionId:
                cleanSourceExceptionId,

              voided:
                false
            }
          },
          {
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true
          }
        ).lean();

      return res.json({
        success: true,

        message:
          'The overtime explanation was saved.',

        review
      });
    } catch (err) {
      console.error(
        'Overtime review save error:',
        err
      );

      if (err?.code === 11000) {
        return res.status(409).json({
          success: false,
          error:
            'An overtime review already exists ' +
            'for this exception.'
        });
      }

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'The overtime explanation could not be saved.'
      });
    }
  }
);

app.get(
  '/api/overtime-reviews',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store =
        getCanonicalStoreName(
          req.query.store
        );

      if (!store) {
        return res.status(400).json({
          success: false,
          error:
            'A valid store is required.'
        });
      }

      const includeAll =
        String(
          req.query.includeAll || ''
        ).toLowerCase() === 'true';

      const filter = {
        store,
        voided: false
      };

      if (!includeAll) {
        const oneYearAgo =
          new Date();

        oneYearAgo.setFullYear(
          oneYearAgo.getFullYear() - 1
        );

        filter.workDate = {
          $gte: oneYearAgo
        };
      }

      const reviews =
        await AttendanceOvertimeReview.find(
          filter
        )
          .sort({
            workDate: -1,
            updatedAt: -1
          })
          .lean();

      return res.json({
        success: true,
        reviews
      });
    } catch (err) {
      console.error(
        'Overtime review retrieval error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Overtime reviews could not be loaded.'
      });
    }
  }
);

const ALLOWED_ATTENDANCE_POINTS = {
  tardy: [0, 1],
  left_early: [0, 1],
  late_and_left_early: [0, 1, 2],
  absence: [0, 1, 2, 3, 4, 5],
  no_call_no_show: [0, 5]
};

function validateAttendancePointValue(
  infractionType,
  points
) {
  const allowed =
    ALLOWED_ATTENDANCE_POINTS[
      infractionType
    ];

  if (!allowed) {
    return {
      valid: false,
      error: 'Invalid infraction type.'
    };
  }

  if (!allowed.includes(points)) {
    return {
      valid: false,
      error:
        `Invalid point value for ${infractionType}`
    };
  }

  return {
    valid: true
  };
}

app.get(
  '/api/attendance-points',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store =
        getCanonicalStoreName(
          req.query.store
        );


        if (!store) {
  return res.status(400).json({
    success: false,
    error: 'A valid store is required.'
  });
}
      const includeAll =
        String(
          req.query.includeAll || ''
        ).toLowerCase() === 'true';

      const employeeNumber =
        String(
          req.query.employeeNumber || ''
        ).trim();

      const filter = {
        store,
        voided: false
      };

      if (employeeNumber) {
        filter.employeeNumber =
          employeeNumber;
      }

      if (!includeAll) {
        const oneYearAgo =
          new Date();

        oneYearAgo.setFullYear(
          oneYearAgo.getFullYear() - 1
        );

        filter.infractionDate = {
          $gte: oneYearAgo
        };
      }

      const pointRecords =
        await AttendancePoint.find(filter)
          .sort({
            infractionDate: -1
          })
          .lean();

      return res.json({
        success: true,
        pointRecords
      });

    } catch (err) {

      console.error(err);

      return res.status(500).json({
        success:false,
        error:err.message
      });

    }
  }
);

app.get('/register', requireGuest, (req, res) => {
  res.render('register.ejs', { error: null })
})

// Password rules for sign-up and password reset. bcrypt only reads the
// first 72 bytes, so very long passwords are capped too.
const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 72

function passwordProblem(password) {
  if (typeof password !== 'string' || !password) {
    return 'Enter a password.'
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Passwords must be at least ${MIN_PASSWORD_LENGTH} characters.`
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_LENGTH) {
    return `Passwords can be at most ${MAX_PASSWORD_LENGTH} characters.`
  }
  return null
}

app.post('/register', requireGuest, async (req, res) => {
  try {
    const quota = await claimIpQuota(
      `register:${req.ip || 'unknown'}`,
      REGISTER_MAX_PER_IP,
      REGISTER_WINDOW_MS
    )

    if (!quota.allowed) {
      console.warn('Sign-up rate limited for IP:', req.ip)
      return res.status(429).render('register.ejs', {
        error:
          'Too many sign-up attempts from your network. ' +
          `Try again in ${formatWait(quota.waitMs)}.`
      })
    }

    const { name, email, password, confirmPassword } = req.body;

    // ✅ check passwords match
    if (password !== confirmPassword) {
      return res.status(400).render('register.ejs', {
        error: "Passwords do not match"
      });
    }

    const weakPassword = passwordProblem(password)
    if (weakPassword) {
      return res.status(400).render('register.ejs', { error: weakPassword })
    }

    const cleanEmail = String(email || '').trim().toLowerCase()

    const existingUser = await findUserByEmail(cleanEmail)

    if (existingUser) {
      return res.status(400).render('register.ejs', { error: 'Email already registered' })
    }

    const hashedPassword = await bcrypt.hash(password, 10)

    // New accounts have no access until the email is verified and an
    // access request is approved
    const user = await User.create({
      name: String(name || '').trim(),
      email: cleanEmail,
      password: hashedPassword,
      role: 'none',
      stores: [],
      accessStatus: 'none',
      emailVerified: false
    })

    // A failed send isn't fatal: the verify page has a resend button
    await sendVerificationEmail(user).catch(err =>
      console.error('Verification email failed:', err)
    )

    res.redirect('/login?registered=1')
  } catch (err) {
    console.error(err)
    res.status(500).render('register.ejs', { error: 'Registration failed' })
  }
})

// ------------------------
// EMAIL VERIFICATION
// ------------------------

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex')
}

// Issues a new verification link (invalidating any earlier one) and emails
// it. Limited to once per 15 minutes per account, claimed atomically.
// Returns { sent: true } or { waitMs } when rate limited.
async function sendVerificationEmail(user) {
  const now = new Date()
  const token = crypto.randomBytes(32).toString('hex')

  const previous = await User.findOneAndUpdate(
    {
      _id: user._id,
      emailVerified: false,
      $or: [
        { lastVerifyEmailAt: null },
        { lastVerifyEmailAt: { $lte: new Date(now.getTime() - VERIFY_EMAIL_INTERVAL_MS) } }
      ]
    },
    {
      $set: {
        lastVerifyEmailAt: now,
        emailVerifyTokenHash: hashToken(token),
        emailVerifyExpiry: new Date(now.getTime() + VERIFY_LINK_LIFETIME_MS)
      }
    }
    // Returns the document as it was before the update, for rollback
  ).lean()

  if (!previous) {
    const current = await User.findById(user._id)
      .select('emailVerified lastVerifyEmailAt')
      .lean()

    if (!current || current.emailVerified) return { sent: false }

    return {
      waitMs: Math.max(
        0,
        new Date(current.lastVerifyEmailAt).getTime() + VERIFY_EMAIL_INTERVAL_MS - now.getTime()
      )
    }
  }

  const link = `${getAppBaseUrl()}/verify-email/${token}`

  try {
    await sendUserEmail({
      to: previous.email,
      name: previous.name,
      type: 'verify-email',
      link,
      subject: 'Confirm your email for the Delaney App',
      text:
        `Hi ${previous.name},\n\n` +
        'Confirm your email address to finish setting up your account:\n' +
        `${link}\n\n` +
        'This link expires in 24 hours. If you did not create an account, ' +
        'you can ignore this email.',
      html:
        `<p>Hi ${escapeHtml(previous.name)},</p>` +
        '<p>Confirm your email address to finish setting up your account:</p>' +
        `<p><a href="${escapeHtml(link)}">Confirm my email</a></p>` +
        '<p>This link expires in 24 hours. If you did not create an account, ' +
        'you can ignore this email.</p>'
    })
  } catch (err) {
    // Nothing was delivered, so don't spend the cooldown
    await User.updateOne(
      { _id: user._id },
      previous.lastVerifyEmailAt
        ? { $set: { lastVerifyEmailAt: previous.lastVerifyEmailAt } }
        : { $unset: { lastVerifyEmailAt: 1 } }
    )
    throw err
  }

  return { sent: true }
}

// Finds the unverified user for a link token that hasn't expired
function findUserByVerifyToken(token) {
  return User.findOne({
    emailVerifyTokenHash: hashToken(token),
    emailVerifyExpiry: { $gt: new Date() },
    emailVerified: false
  }).lean()
}

app.get('/verify-email', requireAuth, (req, res) => {
  if (req.user.emailVerified) {
    return res.redirect(homePathFor(req.user))
  }

  const last = req.user.lastVerifyEmailAt
  const waitMs = last
    ? Math.max(0, new Date(last).getTime() + VERIFY_EMAIL_INTERVAL_MS - Date.now())
    : 0

  res.render('verify-email.ejs', {
    mode: 'pending',
    user: req.user,
    resendWait: waitMs ? formatWait(waitMs) : '',
    message: req.query.message || '',
    error: req.query.error || ''
  })
})

// Defined before /verify-email/:token so "resend" isn't read as a token
app.post('/verify-email/resend', requireAuth, async (req, res) => {
  if (req.user.emailVerified) {
    return res.redirect(homePathFor(req.user))
  }

  try {
    const result = await sendVerificationEmail(req.user)

    if (result.waitMs) {
      return redirectWithMessage(res, '/verify-email', {
        error: `You can send another email in ${formatWait(result.waitMs)}.`
      })
    }

    return redirectWithMessage(res, '/verify-email', {
      message: `A new link was sent to ${req.user.email}.`
    })
  } catch (err) {
    console.error('Verification resend failed:', err)
    return redirectWithMessage(res, '/verify-email', {
      error: 'The email could not be sent. Please try again.'
    })
  }
})

// The emailed link only shows a confirm button. Verifying on GET would let
// email security scanners, which open links automatically, verify an
// address its owner never approved.
app.get('/verify-email/:token', async (req, res) => {
  const user = await findUserByVerifyToken(req.params.token)

  res.render('verify-email.ejs', {
    mode: user ? 'confirm' : 'invalid',
    user: user ? { name: user.name, email: user.email } : null,
    token: req.params.token,
    resendWait: '',
    message: '',
    error: ''
  })
})

app.post('/verify-email/:token', async (req, res) => {
  const user = await User.findOneAndUpdate(
    {
      emailVerifyTokenHash: hashToken(req.params.token),
      emailVerifyExpiry: { $gt: new Date() },
      emailVerified: false
    },
    {
      $set: { emailVerified: true },
      $unset: { emailVerifyTokenHash: 1, emailVerifyExpiry: 1 }
    },
    { returnDocument: 'after' }
  ).lean()

  if (user) {
    console.log('Email verified:', user.email)
    sendVerifiedEmail(user).catch(err =>
      console.error('Email-verified notice failed:', err)
    )
  }

  res.render('verify-email.ejs', {
    mode: user ? 'done' : 'invalid',
    user: user ? { name: user.name, email: user.email } : null,
    token: '',
    resendWait: '',
    message: '',
    error: ''
  })
})

app.post('/logout', (req, res) => {
  res.clearCookie('token')
  res.redirect('/login')
})

// Optional JSON login route for API clients/Postman
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body

    const { user, error } = await attemptLogin(email, password, req.ip)
    if (!user) return res.status(error.status).json({ error: error.message })

    if (!isApproved(user)) {
      return res.status(403).json({
        error: 'Your account has not been approved yet.'
      })
    }

    const token = signToken(user)

    res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        stores: user.stores
      }
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Login failed' })
  }
})

// ------------------------
// PAGE ROUTES
// ------------------------

app.get('/', ...approvedPage, async (req, res) => {
  const home = homePathFor(req.user)

  if (home !== '/') {
    return res.redirect(home)
  }

  const pendingScheduleCount = req.user.role === 'admin'
    ? await PostedSchedule.countDocuments({ 'pending.submittedAt': { $exists: true } })
    : 0

  const storeCards = userStores(req.user).map(store => ({
    store,
    link: storeLinkFor(req.user, store),
    image: STORE_PAGES[store].image
  }))

  res.render('index.ejs', {
    name: req.user.name,
    user: req.user,
    storeCards,
    roleLabel: ROLE_LABELS[req.user.role] || req.user.role,
    canReviewAccess: req.user.role === 'admin',
    canRequestSpace: ['admin', 'manager', 'vendor'].includes(req.user.role),
    pendingScheduleCount,
    // Scheduling Review, one per store the person manages
    reviewStores: STORE_LIST.filter(store => canManageStore(req.user, store)),
    canSeeEvents: canSeeEvents(req.user),
    canRequestTimeOff: ['employee', 'manager'].includes(req.user.role),
    pendingTimeOffCount: await pendingTimeOffCount(req.user)
  })
})

// Floor-space maps: vendors, managers and admins
// Floor-space maps and Final pages: one shared page each (views/store-map.ejs
// and views/store-final.ejs); each store's drawing is views/maps/<mapSvg>.ejs
function storeMapLocals(store) {
  const page = STORE_PAGES[store]
  return {
    storeName: store,
    mapId: page.mapId,
    mapSvg: page.mapSvg,
    mapTitle: page.mapTitle,
    mapMaxWidth: page.mapMaxWidth,
    showClassEvent: page.showClassEvent === true,
    mapPath: page.mapPath,
    finalPath: page.finalPath,
    schedulePath: page.schedulePath,
    // Stores with the built-in daily task board
    taskBoardPath: DAILY_RESPONSIBILITY_STORES.includes(store) ? taskBoardPath(store) : ''
  }
}

for (const store of STORE_LIST) {
  app.get(
    STORE_PAGES[store].mapPath,
    ...approvedPage,
    requireRole('vendor', 'manager'),
    requireStore(store),
    (req, res) => {
      res.render('store-map.ejs', {
        ...storeMapLocals(store),
        user: req.user,
        // Shows the final/schedule buttons and approve/reject controls
        isAdmin: canManageStore(req.user, store),
        mapId: STORE_PAGES[store].mapId
      })
    }
  )
}

// Final pages (managers and admins of the store)
for (const store of STORE_LIST) {
  app.get(STORE_PAGES[store].finalPath, ...managerPage(store), async (req, res) => {
    // ?month=YYYY-MM from the map page; otherwise this month (store time)
    const requested = String(req.query.month || '')
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : currentMonth()

    try {
      const requests = await ItemRequest.find({
        month,
        map_id: STORE_PAGES[store].mapId
      })
        .select('item_id user brand products status')
        .sort({ item_id: 1 })
        .lean()

      res.render('store-final.ejs', {
        ...storeMapLocals(store),
        user: req.user,
        month,
        requests
      })
    } catch (err) {
      console.error(`${store} final page error:`, err)
      res.status(500).send('Error loading final page')
    }
  })
}

// ------------------------
// POSTED SCHEDULES
// ------------------------
//
// Managers submit a week's schedule for approval, admins approve it, and
// employees see approved weeks only. Weeks start on Monday and are stored
// as YYYY-MM-DD dates in the stores' time zone.

const SCHEDULE_DAY_KEYS = [
  'monday', 'tuesday', 'wednesday', 'thursday',
  'friday', 'saturday', 'sunday'
]

const SCHEDULE_GROUPS = {
  manager: 'Managers',
  associate: 'Associates',
  cashier: 'Cashiers'
}

const STORE_TIME_ZONE = 'America/New_York'

// How far from the current week a schedule can be posted
const POST_WEEKS_BACK = 4
const POST_WEEKS_AHEAD = 12

function storeToday() {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: STORE_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date())
}

function parseYmd(ymd) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''))
  if (!match) return null

  const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]))

  // Rejects dates like 2026-02-31 that roll over
  return date.toISOString().slice(0, 10) === ymd ? date : null
}

function addDaysYmd(ymd, days) {
  const date = parseYmd(ymd)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function mondayOf(ymd) {
  const date = parseYmd(ymd)
  const daysSinceMonday = (date.getUTCDay() + 6) % 7
  return addDaysYmd(ymd, -daysSinceMonday)
}

function isMonday(ymd) {
  const date = parseYmd(ymd)
  return Boolean(date) && date.getUTCDay() === 1
}

function formatYmd(ymd, options) {
  return parseYmd(ymd).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    ...options
  })
}

// "Current week", "Next week", or
// "Schedule posted for the week starting on Monday, October 5, 2026"
function weekLabel(weekStart, currentMonday) {
  if (weekStart === currentMonday) return 'Current week'
  if (weekStart === addDaysYmd(currentMonday, 7)) return 'Next week'

  return 'Schedule posted for the week starting on ' +
    formatYmd(weekStart, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

function weekRangeText(weekStart) {
  const short = { month: 'short', day: 'numeric' }
  return `${formatYmd(weekStart, short)} – ` +
    `${formatYmd(addDaysYmd(weekStart, 6), { ...short, year: 'numeric' })}`
}

const cleanText = (value, max) =>
  String(value ?? '').trim().slice(0, max)

// A number of hours between 0 and max, to 2 decimals (0 if not a number)
const cleanHours = (value, max) => {
  const number = Number(value)
  return Number.isFinite(number)
    ? Math.round(Math.min(Math.max(number, 0), max) * 100) / 100
    : 0
}

// Rebuilds a submitted snapshot from known fields only, with size limits.
// Returns null if nothing usable was sent.
function cleanScheduleSnapshot(input) {
  if (!input || typeof input !== 'object') return null

  const groups = []

  for (const group of Array.isArray(input.groups) ? input.groups : []) {
    const type = String(group && group.type)
    if (!SCHEDULE_GROUPS[type]) continue
    if (groups.some(existing => existing.type === type)) continue

    const employees = []

    for (const employee of Array.isArray(group.employees) ? group.employees.slice(0, 500) : []) {
      const name = cleanText(employee && employee.name, 100)
      if (!name) continue

      const days = {}
      const changed = {}
      const hours = {}
      let shiftCount = 0

      for (const day of SCHEDULE_DAY_KEYS) {
        const shifts = Array.isArray(employee.days && employee.days[day])
          ? employee.days[day].slice(0, 6)
          : []

        const flags = Array.isArray(employee.changed && employee.changed[day])
          ? employee.changed[day]
          : []

        days[day] = []
        changed[day] = []

        shifts.forEach((shift, index) => {
          const text = cleanText(shift, 60)
          if (!text) return
          days[day].push(text)
          changed[day].push(flags[index] === true)
        })

        hours[day] = cleanHours(employee.hours && employee.hours[day], 24)
        shiftCount += days[day].length
      }

      // Paid time off hours for the week (not shifts; not overtime)
      const ptoHours = cleanHours(employee.ptoHours, 168)
      const totalHours = cleanHours(employee.totalHours, 168)
      const salaried = employee.salaried === true

      if (shiftCount || ptoHours > 0) {
        employees.push({
          name,
          employeeNumber: cleanText(employee.employeeNumber, 20),
          days,
          // Review details for admins (employees see names and times only)
          changed,
          hours,
          totalHours,
          ptoHours,
          // Salaried: no paid overtime. Hourly: paid for every hour over 40
          // (worked out here if a page from before this change left it out)
          salaried,
          paidOvertimeHours: salaried
            ? 0
            : employee.paidOvertimeHours === undefined || employee.paidOvertimeHours === null
              ? Math.max(0, Math.round((totalHours - 40) * 100) / 100)
              : cleanHours(employee.paidOvertimeHours, 168),
          approvedOvertimeHours: cleanHours(employee.approvedOvertimeHours, 168),
          withinApproval: employee.withinApproval !== false,
          unapprovedOvertimeHours: cleanHours(employee.unapprovedOvertimeHours, 168)
        })
      }
    }

    if (employees.length) {
      groups.push({ type, label: SCHEDULE_GROUPS[type], employees })
    }
  }

  if (!groups.length) return null

  const adjustments = (Array.isArray(input.adjustments) ? input.adjustments : [])
    .slice(0, 1000)
    .map(item => ({
      day: cleanText(item && item.day, 40),
      shift: cleanText(item && item.shift, 100),
      details: cleanText(item && item.details, 300),
      reason: cleanText(item && item.reason, 1000)
    }))

  // Scheduling warnings the manager submitted anyway, and why
  const warnings = (Array.isArray(input.warnings) ? input.warnings : [])
    .slice(0, 200)
    .map(item => ({
      type: cleanText(item && item.type, 40),
      message: cleanText(item && item.message, 500)
    }))
    .filter(item => item.message)

  // When resubmitting a rejected week: the rejection being answered
  const previous = input.previousRejection
  const previousRejection = previous && typeof previous === 'object' && cleanText(previous.reason, 500)
    ? {
        reason: cleanText(previous.reason, 500),
        rejectedBy: cleanText(previous.rejectedBy, 100),
        rejectedAt: isNaN(new Date(previous.rejectedAt)) ? null : new Date(previous.rejectedAt)
      }
    : null

  return {
    templateName: cleanText(input.templateName, 200),
    groups,
    adjustments,
    previousRejection,
    warnings,
    warningsReason: warnings.length ? cleanText(input.warningsReason, 1000) : ''
  }
}

const personRef = user => ({ userId: user._id, name: user.name })

// Inside an update pipeline a string starting with "$" is read as a field
// path, so user-supplied values must be wrapped in $literal there
const literal = value => ({ $literal: value })
const pipelinePersonRef = user => ({
  userId: literal(user._id),
  name: literal(user.name)
})

// Who hears about schedules waiting for approval. SCHEDULE_APPROVAL_NOTIFY_TO
// (comma-separated) overrides the default reviewer.
function scheduleApprovalRecipients() {
  return String(process.env.SCHEDULE_APPROVAL_NOTIFY_TO || 'msimione@delaneyliquors.com,sclark@delaneyliquors.com')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)
}

async function notifyScheduleApprovers(store, weekStart, submitter) {
  const recipients = scheduleApprovalRecipients()

  if (!recipients.length) return null

  const link = `${getAppBaseUrl()}/schedule-approvals`
  const summary =
    `${submitter.name} submitted the ${store} schedule for the week of ` +
    `${weekRangeText(weekStart)} for approval.`

  return sendEmail({
    to: recipients,
    subject: `${store} schedule waiting for approval`,
    text: `${summary}\n\nReview it here: ${link}`,
    html:
      `<p>${escapeHtml(summary)}</p>` +
      `<p><a href="${escapeHtml(link)}">Review schedules</a></p>`
  })
}

// Who hears when a schedule is approved (whoever approved it, including an
// admin's own submission). SCHEDULE_APPROVED_NOTIFY_TO (comma-separated)
// overrides the default address.
function scheduleApprovedRecipients() {
  return String(process.env.SCHEDULE_APPROVED_NOTIFY_TO || 'tech@delaneyliquors.com')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)
}

async function notifyScheduleApproved(store, weekStart, approver) {
  const recipients = scheduleApprovedRecipients()
  if (!recipients.length) return

  const link = `${getAppBaseUrl()}/posted-schedules`
  const summary =
    `The ${store} schedule for the week of ${weekRangeText(weekStart)} ` +
    `was approved by ${approver.name}. Employees can see it now.`

  await sendEmail({
    to: recipients,
    subject: `${store} schedule approved: week of ${weekRangeText(weekStart)}`,
    text: `${summary}\n\nView it here: ${link}`,
    html:
      `<p>${escapeHtml(summary)}</p>` +
      `<p><a href="${escapeHtml(link)}">View posted schedules</a></p>`
  })
}

// Manager submits a week. Admins' own submissions are approved at once.
app.post(
  '/api/posted-schedules',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const weekStart = String(req.body.weekStart || '')
      const currentMonday = mondayOf(storeToday())

      if (!isMonday(weekStart)) {
        return res.status(400).json({
          success: false,
          error: 'Choose the Monday the week starts on.'
        })
      }

      if (
        weekStart < addDaysYmd(currentMonday, -7 * POST_WEEKS_BACK) ||
        weekStart > addDaysYmd(currentMonday, 7 * POST_WEEKS_AHEAD)
      ) {
        return res.status(400).json({
          success: false,
          error:
            `Schedules can be posted up to ${POST_WEEKS_BACK} weeks back ` +
            `and ${POST_WEEKS_AHEAD} weeks ahead.`
        })
      }

      let snapshot = cleanScheduleSnapshot(req.body.snapshot)

      // Shift swaps approved for this week stay in the new version
      let swapsKept = 0
      if (snapshot) {
        const reapplied = await reapplyApprovedSwaps(store, weekStart, snapshot)
        snapshot = reapplied.snapshot
        swapsKept = reapplied.kept
      }

      if (!snapshot) {
        return res.status(400).json({
          success: false,
          error: 'The schedule has no assigned shifts to post.'
        })
      }

      if (snapshot.warnings.length && !snapshot.warningsReason) {
        return res.status(400).json({
          success: false,
          error: 'This schedule has warnings. Enter a reason to submit it anyway.'
        })
      }

      const now = new Date()
      const version = {
        snapshot,
        builderStateJson: cleanBuilderState(req.body.builderState),
        submittedBy: personRef(req.user),
        submittedAt: now
      }

      const autoApprove = req.user.role === 'admin'

      const update = autoApprove
        ? {
            $set: {
              approved: { ...version, approvedBy: personRef(req.user), approvedAt: now }
            },
            $unset: { pending: 1, lastRejection: 1 }
          }
        : { $set: { pending: version } }

      await PostedSchedule.updateOne(
        { store, weekStart },
        update,
        { upsert: true }
      )

      // The submitted schedule replaces any saved progress
      await ScheduleDraft.deleteOne({ store })

      // The schedule is saved either way; a failed approval email is
      // reported back so the manager knows to tell the reviewer directly
      let emailWarning = ''

      if (autoApprove) {
        notifyScheduleApproved(store, weekStart, req.user).catch(err =>
          console.error('Schedule approved notification failed:', err)
        )
        // A past week's hours for people without an ID come from this
        refreshWeekHours(store, weekStart)
      } else {
        try {
          const result = await notifyScheduleApprovers(store, weekStart, req.user)

          if (!result) {
            emailWarning = 'No approval reviewer is set up to receive the email.'
          } else if (result.failed.length) {
            emailWarning =
              'The approval email could not be sent to ' +
              result.failed.map(item => item.to).join(', ') + '.'
          }
        } catch (err) {
          console.error('Schedule approval notification failed:', err)
          emailWarning = 'The approval email could not be sent.'
        }
      }

      console.log('Schedule posted:', {
        store,
        weekStart,
        by: req.user.email,
        status: autoApprove ? 'approved' : 'pending'
      })

      return res.json({
        success: true,
        status: autoApprove ? 'approved' : 'pending',
        weekStart,
        emailWarning,
        swapsKept
      })
    } catch (err) {
      console.error('Post schedule error:', err)
      return res.status(500).json({
        success: false,
        error: 'The schedule could not be posted.'
      })
    }
  }
)

// The Schedule page's working state sent with a submission: kept as JSON
// text (up to ~1 MB) so it round-trips exactly and its keys never reach
// MongoDB as field names. Returns '' if missing or not a JSON object.
function cleanBuilderState(value) {
  const text = typeof value === 'string' ? value : ''
  if (!text || text.length > 1000000) return ''

  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? text : ''
  } catch {
    return ''
  }
}

// A rejected week's saved page state, so the manager can load it and fix it
app.get(
  '/api/posted-schedules/rejected',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const weekStart = String(req.query.week || '')

      const doc = await PostedSchedule.findOne({
        store: req.storeName,
        weekStart,
        'lastRejection.rejectedAt': { $exists: true }
      })
        .select('lastRejection')
        .lean()

      const rejection = doc && doc.lastRejection
      if (!rejection || !rejection.builderStateJson) {
        return res.status(404).json({
          success: false,
          error: 'There is no saved rejected schedule for that week.'
        })
      }

      return res.json({
        success: true,
        weekStart,
        builderState: JSON.parse(rejection.builderStateJson),
        rejection: {
          reason: rejection.reason || '',
          rejectedBy: rejection.rejectedBy && rejection.rejectedBy.name,
          rejectedAt: rejection.rejectedAt
        }
      })
    } catch (err) {
      console.error('Load rejected schedule error:', err)
      return res.status(500).json({
        success: false,
        error: 'The rejected schedule could not be loaded.'
      })
    }
  }
)

// The store's saved in-progress schedule ("Save Progress"), or null
app.get(
  '/api/schedule-draft',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const draft = await ScheduleDraft.findOne({ store: req.storeName }).lean()

      if (!draft) return res.json({ success: true, draft: null })

      return res.json({
        success: true,
        draft: {
          builderState: JSON.parse(draft.builderStateJson),
          weekStart: draft.weekStart || '',
          rejection: draft.rejection && draft.rejection.weekStart ? draft.rejection : null,
          savedBy: draft.savedBy && draft.savedBy.name,
          savedAt: draft.savedAt
        }
      })
    } catch (err) {
      console.error('Load schedule draft error:', err)
      return res.status(500).json({
        success: false,
        error: 'The saved progress could not be loaded.'
      })
    }
  }
)

app.put(
  '/api/schedule-draft',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const builderStateJson = cleanBuilderState(req.body.builderState)

      if (!builderStateJson) {
        return res.status(400).json({
          success: false,
          error: 'There is no schedule to save, or it is too large.'
        })
      }

      const weekStart = String(req.body.weekStart || '')
      const rejection = req.body.rejection
      const rejectedAt = rejection && new Date(rejection.rejectedAt)
      const savedAt = new Date()

      await ScheduleDraft.updateOne(
        { store: req.storeName },
        {
          $set: {
            builderStateJson,
            weekStart: isMonday(weekStart) ? weekStart : '',
            rejection: rejection && typeof rejection === 'object' && isMonday(String(rejection.weekStart || ''))
              ? {
                  weekStart: String(rejection.weekStart),
                  reason: cleanText(rejection.reason, 500),
                  rejectedBy: cleanText(rejection.rejectedBy, 100),
                  rejectedAt: isNaN(rejectedAt) ? null : rejectedAt
                }
              : null,
            savedBy: personRef(req.user),
            savedAt
          }
        },
        { upsert: true }
      )

      return res.json({ success: true, savedAt, savedBy: req.user.name })
    } catch (err) {
      console.error('Save schedule draft error:', err)
      return res.status(500).json({
        success: false,
        error: 'The progress could not be saved.'
      })
    }
  }
)

// Posting status per week, for the manager's Schedule page
app.get(
  '/api/posted-schedules',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const currentMonday = mondayOf(storeToday())

      const docs = await PostedSchedule.aggregate([
        { $match: { store: req.storeName } },
        { $sort: { weekStart: -1 } },
        { $limit: 60 },
        {
          $project: {
            weekStart: 1,
            'approved.submittedBy': 1,
            'approved.approvedBy': 1,
            'approved.approvedAt': 1,
            'pending.submittedBy': 1,
            'pending.submittedAt': 1,
            'lastRejection.reason': 1,
            'lastRejection.rejectedBy': 1,
            'lastRejection.rejectedAt': 1,
            rejectedCanLoad: {
              $gt: [{ $strLenCP: { $ifNull: ['$lastRejection.builderStateJson', ''] } }, 0]
            }
          }
        }
      ])

      return res.json({
        success: true,
        currentMonday,
        weeks: docs.map(doc => ({
          weekStart: doc.weekStart,
          label: weekLabel(doc.weekStart, currentMonday),
          range: weekRangeText(doc.weekStart),
          approved: doc.approved && doc.approved.approvedAt
            ? {
                approvedBy: doc.approved.approvedBy && doc.approved.approvedBy.name,
                approvedAt: doc.approved.approvedAt
              }
            : null,
          pending: doc.pending && doc.pending.submittedAt
            ? {
                submittedBy: doc.pending.submittedBy && doc.pending.submittedBy.name,
                submittedAt: doc.pending.submittedAt
              }
            : null,
          lastRejection: doc.lastRejection && doc.lastRejection.rejectedAt
            ? {
                reason: doc.lastRejection.reason || '',
                rejectedBy: doc.lastRejection.rejectedBy && doc.lastRejection.rejectedBy.name,
                rejectedAt: doc.lastRejection.rejectedAt,
                canLoad: Boolean(doc.rejectedCanLoad)
              }
            : null
        }))
      })
    } catch (err) {
      console.error('List posted schedules error:', err)
      return res.status(500).json({
        success: false,
        error: 'Posted schedules could not be loaded.'
      })
    }
  }
)

// Builds the admin review table in the printable schedule's layout: one
// row per employee (managers, associates, cashiers), shifts by day with
// changed shifts flagged, hours, overtime, and day/grand totals. When the
// week already has an approved version, each cell also carries what
// employees currently see if it differs.
// A store's keyholders (employee numbers) and opening hours, for marking
// who opens and closes on its posted schedules
async function keyholderContext(store) {
  const [links, hours] = await Promise.all([
    PaychexEmployeeLink.find({ store, keyholder: true }).select('employeeNumber').lean(),
    StoreHours.findOne({ store }).lean()
  ])
  return {
    keyholders: new Set(links.map(link => link.employeeNumber)),
    hours: storeHoursView(hours)
  }
}

// The same rule as the printable schedule: every keyholder starting at or
// before opening is an opener, every keyholder working until closing or
// later is a closer. Without hours for a day, the earliest-starting and
// latest-finishing keyholders. Returns Sets of "row|day|shift" keys.
function findOpenersAndClosers(employees, context) {
  const openers = new Set()
  const closers = new Set()
  if (!context || !context.keyholders.size) return { openers, closers }

  const clockToMinutes = value => {
    const match = /^(\d{2}):(\d{2})$/.exec(value || '')
    return match ? Number(match[1]) * 60 + Number(match[2]) : null
  }

  SCHEDULE_DAY_KEYS.forEach((day, dayIndex) => {
    const hours = context.hours[day] || {}
    if (hours.closed) return

    const open = clockToMinutes(hours.open)
    const close = clockToMinutes(hours.close)
    const shifts = []

    employees.forEach((employee, rowIndex) => {
      if (!context.keyholders.has(String(employee.employeeNumber || ''))) return

      ;((employee.days && employee.days[day]) || []).forEach((text, shiftIndex) => {
        const [startText, endText] = String(text).split(' to ')
        const start = clockTextToMinutes(startText)
        let end = clockTextToMinutes(endText)
        if (start == null || end == null) return
        if (end <= start) end += 1440 // ends after midnight
        shifts.push({ key: `${rowIndex}|${dayIndex}|${shiftIndex}`, start, end })
      })
    })

    if (!shifts.length) return
    const earliest = Math.min(...shifts.map(shift => shift.start))
    const latest = Math.max(...shifts.map(shift => shift.end))

    shifts.forEach(shift => {
      if (open == null ? shift.start === earliest : shift.start <= open) openers.add(shift.key)
      if (close == null ? shift.end === latest : shift.end >= close) closers.add(shift.key)
    })
  })

  return { openers, closers }
}

// keyholders: keyholderContext(store), to mark openers and closers (optional)
function buildScheduleReview(snapshot, liveSnapshot, keyholders) {
  const flatten = snap => (snap && Array.isArray(snap.groups) ? snap.groups : [])
    .flatMap(group => group.employees || [])

  const employees = flatten(snapshot)
  const { openers, closers } = findOpenersAndClosers(employees, keyholders)
  const live = liveSnapshot ? flatten(liveSnapshot) : null
  const liveByName = new Map((live || []).map(employee => [employee.name, employee]))

  const rows = employees.map((employee, rowIndex) => {
    const before = live ? liveByName.get(employee.name) : null

    return {
      name: employee.name,
      isNew: Boolean(live) && !before,
      cells: SCHEDULE_DAY_KEYS.map((day, dayIndex) => {
        const shifts = (employee.days && employee.days[day]) || []
        const changed = (employee.changed && employee.changed[day]) || []
        const liveShifts = before ? (before.days[day] || []) : []

        return {
          shifts: shifts.map((text, i) => ({
            text,
            changed: changed[i] === true,
            opens: openers.has(`${rowIndex}|${dayIndex}|${i}`),
            closes: closers.has(`${rowIndex}|${dayIndex}|${i}`)
          })),
          liveShifts,
          differsFromLive: Boolean(live) && before &&
            shifts.join('|') !== liveShifts.join('|')
        }
      }),
      totalHours: employee.totalHours,
      ptoHours: employee.ptoHours || 0,
      salaried: employee.salaried === true,
      // Older submissions had no paid OT: every scheduled hour over 40
      paidOvertimeHours: employee.salaried === true
        ? 0
        : typeof employee.paidOvertimeHours === 'number'
          ? employee.paidOvertimeHours
          : Math.max(0, (employee.totalHours || 0) - 40),
      approvedOvertimeHours: employee.approvedOvertimeHours,
      withinApproval: employee.withinApproval !== false,
      unapprovedOvertimeHours: employee.unapprovedOvertimeHours,
      // Older submissions didn't include hours
      hasHours: typeof employee.totalHours === 'number',
      hasChangedShift: SCHEDULE_DAY_KEYS.some(day =>
        ((employee.changed && employee.changed[day]) || []).includes(true))
    }
  })

  const hasHours = rows.some(row => row.hasHours)

  const dayTotals = SCHEDULE_DAY_KEYS.map(day =>
    employees.reduce((sum, employee) =>
      sum + ((employee.hours && employee.hours[day]) || 0), 0))

  // PTO counts toward total hours (and the budget) but not overtime
  const ptoTotal = rows.reduce((sum, row) => sum + row.ptoHours, 0)

  return {
    rows,
    // Show the opener/closer key when the store has keyholders marked
    keyholdersMarked: Boolean(keyholders && keyholders.keyholders.size),
    hasHours,
    hasPto: ptoTotal > 0,
    ptoTotal,
    dayTotals,
    grandTotal: dayTotals.reduce((sum, value) => sum + value, 0) + ptoTotal,
    // Store-wide overtime: approved OT hours and hours over approval
    totalApprovedOvertime: rows.reduce((sum, row) =>
      sum + (row.hasHours ? row.approvedOvertimeHours : 0), 0),
    totalOverApproval: rows.reduce((sum, row) =>
      sum + (row.hasHours ? row.unapprovedOvertimeHours : 0), 0),
    totalPaidOvertime: rows.reduce((sum, row) =>
      sum + (row.hasHours ? row.paidOvertimeHours : 0), 0),
    // In the live version but no longer scheduled at all
    removedFromLive: live
      ? live.filter(employee => !employees.some(e => e.name === employee.name))
        .map(employee => employee.name)
      : []
  }
}

// A plain printable version of an approved schedule: each group's people
// with their shifts, scheduled hours per person and per day. No warnings,
// change marks, PTO or overtime.
// Scheduled hours for one day of an approved-schedule employee: the hours the
// Schedule page worked out (after breaks), or, for older submissions without
// them, the shift lengths
function snapshotDayHours(employee, day) {
  const saved = employee.hours && employee.hours[day]
  if (typeof saved === 'number') return saved
  return ((employee.days && employee.days[day]) || []).reduce((sum, shift) => {
    const [startText, endText] = String(shift).split(' to ')
    const start = clockTextToMinutes(startText)
    let end = clockTextToMinutes(endText)
    if (start == null || end == null) return sum
    if (end <= start) end += 1440
    return sum + (end - start) / 60
  }, 0)
}

function buildCleanSchedule(snapshot) {
  const groups = ((snapshot && snapshot.groups) || [])
    .map(group => ({
      label: group.label,
      employees: (group.employees || []).map(employee => {
        const hours = SCHEDULE_DAY_KEYS.map(day => snapshotDayHours(employee, day))
        return {
          name: employee.name,
          days: SCHEDULE_DAY_KEYS.map(day => (employee.days && employee.days[day]) || []),
          total: hours.reduce((sum, value) => sum + value, 0),
          hours
        }
      })
    }))
    .filter(group => group.employees.length)

  const dayTotals = SCHEDULE_DAY_KEYS.map((_, index) =>
    groups.reduce((sum, group) =>
      sum + group.employees.reduce((inner, employee) => inner + employee.hours[index], 0), 0))

  return {
    groups,
    dayTotals,
    grandTotal: dayTotals.reduce((sum, value) => sum + value, 0)
  }
}

// Admin review queue
app.get('/schedule-approvals', ...adminPage, async (req, res) => {
  const currentMonday = mondayOf(storeToday())

  const pending = await PostedSchedule.find({ 'pending.submittedAt': { $exists: true } })
    .sort({ 'pending.submittedAt': 1 })
    .lean()

  // Keyholders and store hours, once per store, for the opener/closer marks
  const keyholdersByStore = new Map(await Promise.all(
    [...new Set(pending.map(doc => doc.store))]
      .map(async store => [store, await keyholderContext(store)])
  ))

  // Each week's events from the store's Outlook calendar (never blocks the page)
  const noticesFor = await Promise.all(pending.map(doc =>
    calendarNoticesFor(doc.store, doc.weekStart).catch(err => {
      console.error('Calendar notices error:', err)
      return { configured: true, calendars: [], events: [], error: 'Calendar events could not be loaded.' }
    })))

  res.render('schedule-approvals.ejs', {
    user: req.user,
    items: pending.map((doc, index) => ({
      calendarNotices: noticesFor[index],
      id: String(doc._id),
      store: doc.store,
      weekStart: doc.weekStart,
      label: weekLabel(doc.weekStart, currentMonday),
      range: weekRangeText(doc.weekStart),
      replacesApproved: Boolean(doc.approved && doc.approved.approvedAt),
      submittedBy: doc.pending.submittedBy && doc.pending.submittedBy.name,
      submittedAt: doc.pending.submittedAt,
      snapshot: doc.pending.snapshot || { groups: [], adjustments: [] },
      review: buildScheduleReview(
        doc.pending.snapshot,
        doc.approved && doc.approved.approvedAt ? doc.approved.snapshot : null,
        keyholdersByStore.get(doc.store)
      )
    })),
    dayKeys: SCHEDULE_DAY_KEYS,
    message: req.query.message || '',
    error: req.query.error || ''
  })
})

// Admin: browse approved schedules by store and week, in the same review
// layout as the approvals page (changes, reasons, hours and overtime)
// Admins see every store; managers see the stores they manage. Both can set
// up "Send to Paychex" (managers for their own stores); resetting a week's
// send status is admin-only.
app.get('/posted-schedules', ...approvedPage, requireRole('manager'), async (req, res) => {
  const currentMonday = mondayOf(storeToday())
  const isAdmin = req.user.role === 'admin'
  const stores = STORE_LIST.filter(name => canAccessStore(req.user, name))

  if (!stores.length) {
    return res.status(403).send('You do not manage any stores yet.')
  }

  const requestedStore = getCanonicalStoreName(req.query.store)
  const store = stores.includes(requestedStore) ? requestedStore : stores[0]

  const weeks = await PostedSchedule.find({
    store,
    'approved.approvedAt': { $exists: true }
  })
    .select('weekStart pending.submittedAt')
    .sort({ weekStart: -1 })
    .lean()

  const weekStarts = weeks.map(doc => doc.weekStart)
  const requested = String(req.query.week || '')

  // Default: the current week if posted, else the nearest upcoming one,
  // else the most recent
  const selected = weekStarts.includes(requested)
    ? requested
    : weekStarts.includes(currentMonday)
      ? currentMonday
      : [...weekStarts].reverse().find(week => week > currentMonday) ||
        weekStarts[0] ||
        ''

  const doc = selected
    ? await PostedSchedule.findOne({ store, weekStart: selected }).lean()
    : null

  const approved = doc && doc.approved

  // Who has answered "Can you work these hours?" for this week
  let confirmations = null
  if (approved) {
    const replies = await ScheduleReply.find({ store, weekStart: selected }).lean()
    const byKey = new Map(replies.map(reply => [reply.personKey, reply]))
    const people = scheduleEmails.scheduledPeople(approved.snapshot).map(person => ({
      name: person.name,
      groups: person.groups,
      reply: replyView(byKey.get(person.key), person)
    }))
    const statusOf = person => !person.reply ? 'none' : person.reply.changed ? 'changed' : person.reply.answer
    const order = { no: 0, changed: 1, none: 2, yes: 3 }
    people.forEach(person => { person.status = statusOf(person) })
    people.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name))
    confirmations = {
      people,
      counts: people.reduce((counts, person) => ({ ...counts, [person.status]: counts[person.status] + 1 }),
        { yes: 0, no: 0, none: 0, changed: 0 }),
      canReply: canStillReply(selected)
    }
  }

  // Shifts the Paychex script has logged as sent for this week, per person
  const sentToPaychex = selected && isAdmin
    ? await PaychexSentShift.aggregate([
        { $match: { store, weekStart: selected } },
        { $group: { _id: '$employeeNumber', employeeName: { $last: '$employeeName' }, count: { $sum: 1 } } },
        { $sort: { employeeName: 1 } }
      ])
    : []

  res.render('posted-schedules.ejs', {
    user: req.user,
    isAdmin,
    stores,
    store,
    schedulePath: STORE_PAGES[store].schedulePath,
    taskBoardPath: DAILY_RESPONSIBILITY_STORES.includes(store) ? taskBoardPath(store) : '',
    dayKeys: SCHEDULE_DAY_KEYS,
    weeks: weeks.map(week => ({
      weekStart: week.weekStart,
      label: weekLabel(week.weekStart, currentMonday),
      range: weekRangeText(week.weekStart),
      hasPending: Boolean(week.pending && week.pending.submittedAt)
    })),
    selected: approved
      ? {
          weekStart: selected,
          label: weekLabel(selected, currentMonday),
          range: weekRangeText(selected),
          submittedBy: approved.submittedBy && approved.submittedBy.name,
          submittedAt: approved.submittedAt,
          approvedBy: approved.approvedBy && approved.approvedBy.name,
          approvedAt: approved.approvedAt,
          hasPending: Boolean(doc.pending && doc.pending.submittedAt),
          confirmations,
          clean: buildCleanSchedule(approved.snapshot),
          paychexSync: doc.paychexSync && doc.paychexSync.sentAt
            ? { ...paychexSyncView(doc.paychexSync), failures: doc.paychexSync.failures || [] }
            : null,
          sentToPaychex: sentToPaychex.map(entry => ({
            employeeNumber: entry._id,
            employeeName: entry.employeeName || `#${entry._id}`,
            count: entry.count
          })),
          item: {
            snapshot: approved.snapshot || { groups: [], adjustments: [] },
            review: buildScheduleReview(approved.snapshot, null, await keyholderContext(store)),
            replacesApproved: false
          }
        }
      : null,
    // "Send to Paychex" setup for this admin or manager
    paychexSyncKeyCreatedAt: req.user.paychexSyncKeyHash ? req.user.paychexSyncKeyCreatedAt : null
  })
})

// ------------------------
// EVENTS (OUTLOOK CALENDARS, READ LIVE)
// ------------------------
//
// lib/outlookCalendar.js reads the calendars in OUTLOOK_CALENDARS through
// Microsoft Graph each time (cached in memory for 5 minutes); nothing is
// saved to the database. OUTLOOK_EVENTS_ROLES (comma-separated, default
// "admin,manager") sets who can open the page.

const eventsRoles = () => String(process.env.OUTLOOK_EVENTS_ROLES || 'admin,manager')
  .split(',').map(role => role.trim().toLowerCase()).filter(Boolean)

const canSeeEvents = user => Boolean(user) && (user.role === 'admin' || eventsRoles().includes(user.role))

// The store a calendar is named for ("Branford Scheduling Events"), or ''
function calendarStore(label) {
  const name = String(label || '').trim().toLowerCase()
  return [...STORE_LIST]
    .sort((a, b) => b.length - a.length)
    .find(store => name === store.toLowerCase() || name.startsWith(`${store.toLowerCase()} `)) || ''
}

// "13:30" -> "1:30 PM"
function clockText(hhmm) {
  const [hours, minutes] = String(hhmm || '').split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return ''
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`
}

app.get('/events', ...approvedPage, async (req, res) => {
  if (!canSeeEvents(req.user)) return sendForbiddenPage(res)

  const isAdmin = req.user.role === 'admin'
  const today = storeToday()
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || '')) ? String(req.query.month) : today.slice(0, 7)
  const monthStart = `${month}-01`
  const nextMonthStart = addDaysYmd(monthStart, 32).slice(0, 7) + '-01'
  const monthEnd = addDaysYmd(nextMonthStart, -1)

  // Monday-to-Sunday weeks covering the month
  const gridStart = mondayOf(monthStart)
  const gridEnd = addDaysYmd(mondayOf(monthEnd), 6)

  // Admins can skip the memory cache (5 minutes for events, 10 for the
  // list of calendars)
  if (isAdmin && req.query.refresh === '1') outlookCalendar.clearCache()

  const missing = outlookCalendar.missingSettings()
  const listed = missing.length ? { calendars: [], errors: [] } : await outlookCalendar.listCalendars()

  // "Branford Scheduling Events" belongs to Branford: people see the
  // calendars of their own stores, plus any not named for a store
  const calendars = listed.calendars.filter(calendar => {
    const store = calendarStore(calendar.label)
    return !store || canAccessStore(req.user, store)
  })
  const requested = String(req.query.calendar || 'all')
  const chosen = calendars.filter(calendar => requested === 'all' || calendar.key === requested)
  const shown = chosen.length ? chosen : calendars

  const loaded = shown.length
    ? await outlookCalendar.eventsFor(shown, gridStart, gridEnd)
    : { events: [], errors: [] }
  const events = loaded.events
  // Finding the calendars failed (e.g. no consent yet): admins see why
  const errors = [...(isAdmin ? listed.errors : listed.errors.length ? [{ label: 'Outlook', message: listed.errors[0].message }] : []), ...loaded.errors]

  const timeLabel = (event, date) => {
    if (event.isAllDay) return 'All day'
    if (date !== event.startDate) return date === event.lastDate ? `Until ${clockText(event.endTime)}` : 'All day (cont.)'
    return `${clockText(event.startTime)}${event.endDate === event.startDate ? ` – ${clockText(event.endTime)}` : ''}`
  }
  const eventView = (event, date) => ({
    subject: event.subject,
    isPrivate: event.isPrivate,
    location: event.location,
    organizer: event.organizer,
    calendarLabel: event.calendarLabel,
    color: event.color,
    time: timeLabel(event, date),
    webLink: event.webLink
  })

  const weeks = []
  for (let weekStart = gridStart; weekStart <= gridEnd; weekStart = addDaysYmd(weekStart, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, index) => {
      const date = addDaysYmd(weekStart, index)
      return {
        date,
        day: Number(date.slice(8, 10)),
        inMonth: date.slice(0, 7) === month,
        isToday: date === today,
        events: events
          .filter(event => event.startDate <= date && event.lastDate >= date)
          .map(event => eventView(event, date))
      }
    }))
  }

  // The month as a list, by day (also what phones show)
  const agenda = weeks.flat()
    .filter(day => day.inMonth && day.events.length)
    .map(day => ({
      date: day.date,
      label: formatYmd(day.date, { weekday: 'long', month: 'long', day: 'numeric' }),
      isToday: day.isToday,
      events: day.events
    }))

  res.render('events.ejs', {
    user: req.user,
    isAdmin,
    month,
    monthLabel: formatYmd(monthStart, { month: 'long', year: 'numeric' }),
    previousMonth: addDaysYmd(monthStart, -1).slice(0, 7),
    nextMonth: nextMonthStart.slice(0, 7),
    thisMonth: today.slice(0, 7),
    calendars: calendars.map(({ key, label, color }) => ({ key, label, color })),
    calendarKey: chosen.length && requested !== 'all' ? requested : 'all',
    weeks,
    agenda,
    missing,
    errors: errors.map(error => ({ label: error.label, message: error.message, detail: isAdmin ? error.detail : '' }))
  })
})

// A store's calendar events for one week, as notices for the people building
// and approving its schedule. Only calendars named for the store count
// ("Branford Scheduling Events"). Returns
// { configured, calendars: [labels], events: [{ days, time, subject, location }], error }
async function calendarNoticesFor(store, weekStart) {
  if (outlookCalendar.missingSettings().length) return { configured: false, calendars: [], events: [] }

  const listed = await outlookCalendar.listCalendars()
  const calendars = listed.calendars.filter(calendar => calendarStore(calendar.label) === store)
  if (!calendars.length) {
    return {
      configured: true,
      calendars: [],
      events: [],
      error: listed.errors.some(error => error.discovery) ? 'Calendar events could not be loaded.' : ''
    }
  }

  const weekEnd = addDaysYmd(weekStart, 6)
  const { events, errors } = await outlookCalendar.eventsFor(calendars, weekStart, weekEnd)
  const dayText = ymd => formatYmd(ymd, { weekday: 'short', month: 'short', day: 'numeric' })

  return {
    configured: true,
    calendars: calendars.map(calendar => calendar.label),
    events: events.map(event => ({
      days: event.lastDate > event.startDate
        ? `${dayText(event.startDate)} – ${dayText(event.lastDate)}`
        : dayText(event.startDate),
      time: event.isAllDay
        ? 'All day'
        : `${clockText(event.startTime)} – ${clockText(event.endTime)}`,
      subject: event.subject,
      location: event.location
    })),
    error: errors.length ? 'Some calendar events could not be loaded.' : ''
  }
}

// Calendar notices for the week being built (Schedule page)
app.get(
  '/api/calendar-notices',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    const weekStart = String(req.query.week || '')
    if (!isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Choose the Monday the week starts on.' })
    }
    try {
      return res.json({ success: true, ...(await calendarNoticesFor(req.storeName, weekStart)) })
    } catch (err) {
      console.error('Calendar notices error:', err)
      return res.json({ success: true, configured: true, calendars: [], events: [], error: 'Calendar events could not be loaded.' })
    }
  }
)

// Admin: is the Outlook connection working? (sign-in, then each calendar)
app.get('/admin/outlook-check', ...adminPage, async (req, res) => {
  const missing = outlookCalendar.missingSettings()
  const result = { missingSettings: missing, signIn: null, calendars: [] }
  try {
    await outlookCalendar.accessToken()
    result.signIn = 'ok'
  } catch (err) {
    result.signIn = { error: err.message, detail: err.detail || '' }
    return res.json(result)
  }

  outlookCalendar.clearCache()
  const today = storeToday()
  const listed = await outlookCalendar.listCalendars()
  result.findingCalendars = listed.errors.length ? listed.errors : 'ok'
  for (const calendar of listed.calendars) {
    const { events, errors } = await outlookCalendar.eventsFor([calendar], today, addDaysYmd(today, 30))
    const about = { label: calendar.label, store: calendarStore(calendar.label) || '(every store)', mailbox: calendar.mailbox }
    result.calendars.push(errors.length
      ? { ...about, error: errors[0].message, detail: errors[0].detail }
      : { ...about, ok: true, eventsNext30Days: events.length })
  }
  res.json(result)
})

// Scheduling Review: running hours totals by month, season and year, per
// store and per person, from the recorded weeks (WeeklyHours). Admins see
// every store; managers see the stores they manage.
const REVIEW_PERIOD_TYPES = { month: 'Month', season: 'Season', year: 'Year' }

function reviewPeriodLabel(type, value) {
  if (type === 'month') {
    return new Date(`${value}-15T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' })
  }
  if (type === 'season') {
    const [year, id] = value.split('-')
    const season = SEASONS.find(entry => entry.id === id)
    return id === 'winter'
      ? `${season.label} ${year}–${String(Number(year) + 1).slice(-2)}`
      : `${season.label} ${year}`
  }
  return value
}

// Sorts seasons in calendar order (winter last in its year)
const reviewPeriodSortKey = (type, value) => {
  if (type !== 'season') return value
  const [year, id] = value.split('-')
  return `${year}-${['spring', 'summer', 'fall', 'winter'].indexOf(id)}`
}

// Totals for a set of recorded weeks, overall and per person
function sumRecordedWeeks(weeks) {
  const people = new Map()
  const totals = { scheduled: 0, worked: 0, noIdHours: 0, budgetHours: 0 }
  let budgetWeeks = 0

  // Oldest first, so each person shows their latest name
  for (const week of [...weeks].sort((a, b) => a.weekStart.localeCompare(b.weekStart))) {
    totals.scheduled += week.totals.scheduled
    totals.worked += week.totals.worked
    totals.noIdHours += week.totals.noIdHours
    if (typeof week.budgetHours === 'number') {
      totals.budgetHours += week.budgetHours
      budgetWeeks++
    }
    for (const employee of week.employees || []) {
      const entry = people.get(employee.key) || { scheduled: 0, worked: 0, weeks: 0 }
      entry.name = employee.name
      entry.employeeNumber = employee.employeeNumber
      entry.canPunch = employee.canPunch
      entry.scheduled += employee.scheduled
      entry.worked += employee.worked
      entry.weeks++
      people.set(employee.key, entry)
    }
  }

  return {
    weekCount: weeks.length,
    totals: {
      scheduled: round2(totals.scheduled),
      worked: round2(totals.worked),
      difference: round2(totals.worked - totals.scheduled),
      noIdHours: round2(totals.noIdHours),
      // Only when every week has a budget
      budgetHours: weeks.length && budgetWeeks === weeks.length ? round2(totals.budgetHours) : null
    },
    people: [...people.values()]
      .map(entry => ({
        ...entry,
        scheduled: round2(entry.scheduled),
        worked: round2(entry.worked),
        difference: round2(entry.worked - entry.scheduled)
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
}

app.get('/scheduling-review', ...approvedPage, requireRole('manager'), async (req, res) => {
  const stores = STORE_LIST.filter(name => canManageStore(req.user, name))
  if (!stores.length) {
    return res.status(403).send('You do not manage any stores yet.')
  }

  const requestedStore = getCanonicalStoreName(req.query.store)
  const store = stores.includes(requestedStore) ? requestedStore : stores[0]

  const weeks = await WeeklyHours.find({ store }).sort({ weekStart: 1 }).lean()

  // Scheduled hours uploaded but no punches yet: listed, but left out of the
  // totals until the actual hours are uploaded (the week is recorded again)
  const missingActuals = week => !(week.employees || []).some(employee => employee.canPunch && employee.worked > 0)
  const counted = list => list.filter(week => !missingActuals(week))

  const periodType = Object.hasOwn(REVIEW_PERIOD_TYPES, req.query.period) ? req.query.period : 'month'
  const periods = [...new Set(weeks.map(week => week[periodType]))]
    .sort((a, b) => reviewPeriodSortKey(periodType, b).localeCompare(reviewPeriodSortKey(periodType, a)))
  const requested = String(req.query.value || '')
  const value = periods.includes(requested) ? requested : periods[0] || ''

  // The month, season and year of the latest recorded week, so far
  const latest = weeks[weeks.length - 1]
  const running = latest
    ? Object.keys(REVIEW_PERIOD_TYPES).map(type => ({
        type,
        typeLabel: REVIEW_PERIOD_TYPES[type],
        value: latest[type],
        label: reviewPeriodLabel(type, latest[type]),
        ...sumRecordedWeeks(counted(weeks.filter(week => week[type] === latest[type])))
      }))
    : []

  const periodWeeks = weeks.filter(week => week[periodType] === value)

  res.render('scheduling-review.ejs', {
    user: req.user,
    stores,
    store,
    periodTypes: REVIEW_PERIOD_TYPES,
    periodType,
    periods: periods.map(period => ({ value: period, label: reviewPeriodLabel(periodType, period) })),
    running,
    firstWeekRange: weekRangeText(WEEKLY_HOURS_FIRST_WEEK),
    // Only stores with people who can't punch get the no-ID columns
    tracksNoId: weeks.some(week => week.totals.noIdHours > 0),
    selected: value
      ? {
          value,
          label: reviewPeriodLabel(periodType, value),
          ...sumRecordedWeeks(counted(periodWeeks)),
          weeks: [...periodWeeks].reverse().map(week => ({
            weekStart: week.weekStart,
            range: weekRangeText(week.weekStart),
            ...week.totals,
            difference: round2(week.totals.worked - week.totals.scheduled),
            budgetHours: week.budgetHours,
            hasApprovedSchedule: week.hasApprovedSchedule,
            missingActuals: missingActuals(week)
          }))
        }
      : null
  })
})

// Approve or reject exactly the version the admin reviewed: the form sends
// the pending version's submittedAt, so a resubmission made in the meantime
// isn't approved unseen.
function pendingVersionFilter(req) {
  const submittedAt = new Date(String(req.body.submittedAt || ''))

  if (!mongoose.isValidObjectId(req.params.id) || isNaN(submittedAt)) {
    return null
  }

  return {
    _id: new mongoose.Types.ObjectId(req.params.id),
    'pending.submittedAt': submittedAt
  }
}

app.post('/schedule-approvals/:id/approve', ...adminPage, async (req, res) => {
  try {
    const filter = pendingVersionFilter(req)
    if (!filter) {
      return redirectWithMessage(res, '/schedule-approvals', { error: 'Schedule not found.' })
    }

    const doc = await PostedSchedule.collection.findOneAndUpdate(
      filter,
      [
        {
          $set: {
            approved: {
              $mergeObjects: [
                '$pending',
                { approvedBy: pipelinePersonRef(req.user), approvedAt: literal(new Date()) }
              ]
            }
          }
        },
        { $unset: ['pending', 'lastRejection'] }
      ],
      { returnDocument: 'after' }
    )

    if (!doc) {
      return redirectWithMessage(res, '/schedule-approvals', {
        error: 'That schedule was changed or already reviewed. Please check it again.'
      })
    }

    console.log('Schedule approved:', { store: doc.store, weekStart: doc.weekStart, by: req.user.email })

    notifyScheduleApproved(doc.store, doc.weekStart, req.user).catch(err =>
      console.error('Schedule approved notification failed:', err)
    )
    // A past week's hours for people without an ID come from this
    refreshWeekHours(doc.store, doc.weekStart)

    return redirectWithMessage(res, '/schedule-approvals', {
      message: `Approved the ${doc.store} schedule for ${weekRangeText(doc.weekStart)}. Employees can see it now.`
    })
  } catch (err) {
    console.error('Approve schedule error:', err)
    return redirectWithMessage(res, '/schedule-approvals', { error: 'Could not approve the schedule.' })
  }
})

app.post('/schedule-approvals/:id/reject', ...adminPage, async (req, res) => {
  try {
    const filter = pendingVersionFilter(req)
    if (!filter) {
      return redirectWithMessage(res, '/schedule-approvals', { error: 'Schedule not found.' })
    }

    // The manager needs to know what to fix
    if (!cleanText(req.body.reason, 500)) {
      return redirectWithMessage(res, '/schedule-approvals', {
        error: 'Enter a reason to reject the schedule.'
      })
    }

    const doc = await PostedSchedule.collection.findOneAndUpdate(
      filter,
      [
        {
          $set: {
            lastRejection: {
              reason: literal(cleanText(req.body.reason, 500)),
              rejectedBy: pipelinePersonRef(req.user),
              rejectedAt: literal(new Date()),
              submittedAt: '$pending.submittedAt',
              // Kept so the manager can load it back and fix it
              submittedBy: '$pending.submittedBy',
              snapshot: '$pending.snapshot',
              builderStateJson: '$pending.builderStateJson'
            }
          }
        },
        { $unset: 'pending' }
      ],
      { returnDocument: 'after' }
    )

    if (!doc) {
      return redirectWithMessage(res, '/schedule-approvals', {
        error: 'That schedule was changed or already reviewed. Please check it again.'
      })
    }

    return redirectWithMessage(res, '/schedule-approvals', {
      message: `Rejected the ${doc.store} schedule for ${weekRangeText(doc.weekStart)}.`
    })
  } catch (err) {
    console.error('Reject schedule error:', err)
    return redirectWithMessage(res, '/schedule-approvals', { error: 'Could not reject the schedule.' })
  }
})

function isViewersRow(user, store, employee) {
  const link = (user.rosterLinks || []).find(item => item.store === store)

  if (link) {
    return Boolean(employee.employeeNumber) &&
      employee.employeeNumber === link.employeeNumber
  }

  return employee.name.trim().toLowerCase() ===
    String(user.name || '').trim().toLowerCase()
}

// ------------------------
// SCHEDULE CONFIRMATIONS ("Can you work these hours?")
// ------------------------
//
// Everyone with shifts on an approved schedule can answer yes, or no with
// a reason: on their schedule page (logged in) or from the "Yes" link in
// their schedule email (a signed link, no login; see lib/scheduleEmails.js).
// Managers and admins see the answers on Posted Schedules. Answers can be
// given or changed until the week ends. If the schedule is changed after
// someone answered, their answer is shown as given for the earlier version.

const replySecret = () => process.env.JWT_SECRET

const canStillReply = weekStart => addDaysYmd(weekStart, 6) >= storeToday()

const approvedScheduleDoc = (store, weekStart) =>
  PostedSchedule.findOne({ store, weekStart, 'approved.approvedAt': { $exists: true } })
    .select('store weekStart approved.snapshot.groups approved.approvedAt')
    .lean()

// A reply as the pages show it; changed: given before the shifts changed
function replyView(reply, person) {
  if (!reply) return null
  return {
    answer: reply.answer,
    reason: reply.reason || '',
    answeredAt: reply.answeredAt,
    via: reply.via,
    changed: Boolean(person && reply.shiftsSignature && reply.shiftsSignature !== person.signature)
  }
}

function cleanReply(body) {
  const answer = body && (body.answer === 'yes' || body.answer === 'no') ? body.answer : ''
  const reason = cleanText(body && body.reason, 500)
  if (!answer) return { error: 'Choose yes or no.' }
  if (answer === 'no' && !reason) return { error: "Tell us why you can't work these hours." }
  return { answer, reason: answer === 'no' ? reason : '' }
}

function saveScheduleReply({ store, weekStart, person, answer, reason, via, user }) {
  return ScheduleReply.findOneAndUpdate(
    { store, weekStart, personKey: person.key },
    {
      $set: {
        employeeNumber: person.employeeNumber,
        employeeName: person.name,
        answer,
        reason,
        shiftsSignature: person.signature,
        via,
        answeredBy: user ? personRef(user) : { name: person.name },
        answeredAt: new Date()
      }
    },
    { upsert: true, returnDocument: 'after', runValidators: true }
  ).lean()
}

// The viewer's own entry on an approved schedule (null if they have no shifts)
function viewersScheduledPerson(user, store, doc) {
  if (!doc) return null
  return scheduleEmails.scheduledPeople(doc.approved.snapshot)
    .find(person => isViewersRow(user, store, person)) || null
}

// From the schedule page
app.post('/api/schedule-reply', ...approvedApi, async (req, res) => {
  try {
    const store = getCanonicalStoreName(req.body && req.body.store)
    const weekStart = String((req.body && req.body.weekStart) || '')

    if (!store || !canAccessStore(req.user, store) || !isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Schedule not found.' })
    }
    if (!canStillReply(weekStart)) {
      return res.status(400).json({ success: false, error: 'This week is over, so it can no longer be answered.' })
    }

    const cleaned = cleanReply(req.body)
    if (cleaned.error) return res.status(400).json({ success: false, error: cleaned.error })

    const person = viewersScheduledPerson(req.user, store, await approvedScheduleDoc(store, weekStart))
    if (!person) {
      return res.status(403).json({ success: false, error: "You don't have any shifts on this schedule." })
    }

    const reply = await saveScheduleReply({ store, weekStart, person, ...cleaned, via: 'page', user: req.user })
    return res.json({ success: true, reply: replyView(reply, person) })
  } catch (err) {
    console.error('Schedule reply error:', err)
    return res.status(500).json({ success: false, error: 'Your answer could not be saved. Please try again.' })
  }
})

// From the "Yes" link in a schedule email: no login, the link itself says
// who it's for. Opening the link (?answer=yes) saves "yes" straight away:
// the page posts the answer from the browser as it loads. The save is a
// POST from the page, not the GET itself, so email security scanners that
// only fetch links don't answer for anyone.
async function scheduleReplyContext(token) {
  const claim = scheduleEmails.verifyReplyToken(replySecret(), token)
  if (!claim) {
    return { error: 'This link has expired or is not valid. You can still answer on your schedule page in the app.' }
  }

  const doc = await approvedScheduleDoc(claim.store, claim.weekStart)
  const person = doc
    ? scheduleEmails.scheduledPeople(doc.approved.snapshot).find(entry => entry.key === claim.key)
    : null
  const scheduleLink = STORE_PAGES[claim.store]
    ? `${STORE_PAGES[claim.store].employeePath}?week=${claim.weekStart}`
    : '/'

  if (!person) {
    return {
      claim,
      scheduleLink,
      error: `You no longer have shifts on the ${claim.store} schedule for the week of ${weekRangeText(claim.weekStart)}. ` +
        'Check your schedule page in the app.'
    }
  }

  const reply = await ScheduleReply.findOne({
    store: claim.store,
    weekStart: claim.weekStart,
    personKey: claim.key
  }).lean()

  const tasks = scheduleEmails.tasksForPerson(
    await loadWeekTasks(claim.store, claim.weekStart, doc.approved.approvedAt), person)

  return { claim, person, scheduleLink, tasks, reply: replyView(reply, person) }
}

function renderScheduleReplyPage(res, context, { status = 200, preselect = '', saved = false, error = '', reason = '', autoYes = false } = {}) {
  // The link is the key: don't pass it on to other sites or let it be cached
  res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
  const { claim, person } = context
  return res.status(context.error ? 404 : status).render('schedule-reply.ejs', {
    pageError: context.error || '',
    store: claim ? claim.store : '',
    range: claim ? weekRangeText(claim.weekStart) : '',
    name: person ? person.name : '',
    days: person
      ? scheduleEmails.weekDays(claim.weekStart, person.days).map(day => ({
          ...day,
          tasks: (context.tasks && context.tasks.built && context.tasks.byDate[day.date] || []).map(scheduleEmails.taskLine)
        }))
      : [],
    // null: no task board for this store; false: not set yet; true: shown under each day
    tasksBuilt: context.tasks ? context.tasks.built : null,
    reply: context.reply || null,
    canReply: Boolean(claim && canStillReply(claim.weekStart)),
    scheduleLink: context.scheduleLink || '/',
    preselect,
    saved,
    error,
    reason,
    autoYes
  })
}

app.get('/schedule-reply/:token', async (req, res) => {
  try {
    const context = await scheduleReplyContext(req.params.token)
    const wantsYes = req.query.answer === 'yes'
    const alreadyYes = Boolean(context.reply && context.reply.answer === 'yes' && !context.reply.changed)
    return renderScheduleReplyPage(res, context, {
      preselect: req.query.answer === 'no' ? 'no' : wantsYes ? 'yes' : '',
      // Opening the email's Yes link again shows the thank-you, not a re-save
      saved: req.query.saved === '1' || (wantsYes && alreadyYes),
      autoYes: wantsYes && !alreadyYes && !context.error &&
        Boolean(context.claim && canStillReply(context.claim.weekStart))
    })
  } catch (err) {
    console.error('Schedule reply page error:', err)
    return res.status(500).send('This page could not be loaded. Please try again.')
  }
})

app.post('/schedule-reply/:token', async (req, res) => {
  try {
    const context = await scheduleReplyContext(req.params.token)
    if (context.error) return renderScheduleReplyPage(res, context)

    if (!canStillReply(context.claim.weekStart)) {
      return renderScheduleReplyPage(res, context, { status: 400, error: 'This week is over, so it can no longer be answered.' })
    }

    const cleaned = cleanReply(req.body)
    if (cleaned.error) {
      return renderScheduleReplyPage(res, context, {
        status: 400,
        error: cleaned.error,
        preselect: req.body && req.body.answer === 'no' ? 'no' : '',
        reason: cleanText(req.body && req.body.reason, 500)
      })
    }

    const { store, weekStart } = context.claim
    await saveScheduleReply({ store, weekStart, person: context.person, ...cleaned, via: 'email', user: null })
    // Without ?answer=, so reloading the thank-you page doesn't save again
    return res.redirect(303, `/schedule-reply/${encodeURIComponent(req.params.token)}?saved=1`)
  } catch (err) {
    console.error('Schedule reply save error:', err)
    return res.status(500).send('Your answer could not be saved. Please go back and try again.')
  }
})

// ------------------------
// SHIFT SWAPS
// ------------------------
//
// From their schedule page, someone with a shift on an approved schedule
// can trade it for a coworker's shift, or give it to a coworker who isn't
// working then. The coworker accepts on their own schedule page, then a
// manager or admin of the store approves it on Time Off Requests, which
// changes the approved schedule (so the Paychex reminder treats the week as
// revised, and the task board asks for that week's tasks again).
//
// Who can swap with whom: associates and cashiers with each other; managers
// only with managers; a manager can also take (be given) an associate's or
// cashier's shift. A swap approved for a week is kept if the week's
// schedule is submitted again from the Schedule page (it's applied to the
// new version whenever the same shift is still there).
//
// Emails go through the tech@ relay (sendUserEmail), one per person: to both
// employees and the store's managers when a swap is requested, and when
// it's approved, denied or declined.

const SWAP_OPEN = ['awaiting-coworker', 'awaiting-manager']
const SWAP_MAX_OPEN_PER_PERSON = 10
const ROSTER_ROLE_TYPES = { Manager: 'manager', Associate: 'associate', Cashier: 'cashier' }

// '9:00 AM to 5:00 PM' -> { s, e } in minutes (e passes 1440 after midnight)
function shiftSpan(text) {
  const [startText, endText] = String(text || '').split(' to ')
  const s = clockTextToMinutes(startText)
  let e = clockTextToMinutes(endText)
  if (s == null || e == null) return null
  if (e <= s) e += 1440
  return { s, e }
}

const spansOverlap = (a, b) => Boolean(a && b && a.s < b.e && b.s < a.e)

// Can a shift from a `fromType` row go to someone of `toType`?
// Managers' shifts only go to managers; anyone else's can go to anyone.
const swapRoleAllowed = (fromType, toType) =>
  fromType === 'manager' ? toType === 'manager' : Boolean(SCHEDULE_GROUPS[toType])

const swapDate = (weekStart, day) => addDaysYmd(weekStart, SCHEDULE_DAY_KEYS.indexOf(day))

const swapDayLabel = (weekStart, day) =>
  formatYmd(swapDate(weekStart, day), { weekday: 'short', month: 'short', day: 'numeric' })

// Every row of one person in a snapshot: [{ group, employee }]
function swapRowsOf(snapshot, key) {
  const rows = []
  for (const group of (snapshot && snapshot.groups) || []) {
    for (const employee of group.employees || []) {
      if (scheduleEmails.personKeyOf(employee) === key) rows.push({ group, employee })
    }
  }
  return rows
}

// The row holding this person's shift: { group, employee, index } or null
function swapFindShift(snapshot, key, day, shift) {
  for (const row of swapRowsOf(snapshot, key)) {
    const index = ((row.employee.days && row.employee.days[day]) || []).indexOf(shift)
    if (index !== -1) return { ...row, index }
  }
  return null
}

// All of a person's shifts on one day, leaving out one of them
function swapDayShifts(snapshot, key, day, skip) {
  const list = swapRowsOf(snapshot, key).flatMap(row => (row.employee.days && row.employee.days[day]) || [])
  if (skip) {
    const at = list.indexOf(skip)
    if (at !== -1) list.splice(at, 1)
  }
  return list
}

// Why this swap can't be made on this snapshot, or '' if it can.
// futureOnly: the shifts must not have started yet (new requests, approval)
function swapProblem(snapshot, swap, { futureOnly = true } = {}) {
  const { from, to } = swap
  const today = storeToday()

  if (!swapFindShift(snapshot, from.key, from.day, from.shift)) {
    return `${from.name} no longer has the ${swapDayLabel(swap.weekStart, from.day)} shift (${from.shift}) on the approved schedule.`
  }
  if (futureOnly && swapDate(swap.weekStart, from.day) < today) {
    return `The ${swapDayLabel(swap.weekStart, from.day)} shift has already passed.`
  }

  if (swap.type === 'trade') {
    if (!swapFindShift(snapshot, to.key, to.day, to.shift)) {
      return `${to.name} no longer has the ${swapDayLabel(swap.weekStart, to.day)} shift (${to.shift}) on the approved schedule.`
    }
    if (futureOnly && swapDate(swap.weekStart, to.day) < today) {
      return `The ${swapDayLabel(swap.weekStart, to.day)} shift has already passed.`
    }
  }

  // Nobody ends up working two shifts at once
  const fromSpan = shiftSpan(from.shift)
  const toGivesSameDay = swap.type === 'trade' && to.day === from.day ? to.shift : null
  if (swapDayShifts(snapshot, to.key, from.day, toGivesSameDay).some(shift => spansOverlap(shiftSpan(shift), fromSpan))) {
    return `${to.name} is already working during the ${swapDayLabel(swap.weekStart, from.day)} shift (${from.shift}).`
  }
  if (swap.type === 'trade') {
    const toSpan = shiftSpan(to.shift)
    const fromGivesSameDay = to.day === from.day ? from.shift : null
    if (swapDayShifts(snapshot, from.key, to.day, fromGivesSameDay).some(shift => spansOverlap(shiftSpan(shift), toSpan))) {
      return `${from.name} is already working during the ${swapDayLabel(swap.weekStart, to.day)} shift (${to.shift}).`
    }
  }
  return ''
}

const swapRound = value => Math.round(value * 100) / 100

function swapRecalcOvertime(employee) {
  if (!employee.salaried) employee.paidOvertimeHours = Math.max(0, swapRound((employee.totalHours || 0) - 40))
}

// Takes one shift off a row; returns the hours it counted for
function swapTakeShift(found, day) {
  const employee = found.employee
  const shifts = employee.days[day]
  const spans = shifts.map(shiftSpan)
  const minutes = span => (span ? span.e - span.s : 0)
  const allMinutes = spans.reduce((sum, span) => sum + minutes(span), 0)
  const dayHours = Number((employee.hours && employee.hours[day]) || 0)
  // The day's hours may have a break taken off: move this shift's share
  const hours = allMinutes ? swapRound(dayHours * minutes(spans[found.index]) / allMinutes) : 0

  shifts.splice(found.index, 1)
  if (Array.isArray(employee.changed && employee.changed[day])) employee.changed[day].splice(found.index, 1)
  if (employee.hours) employee.hours[day] = swapRound(Math.max(0, dayHours - hours))
  employee.totalHours = swapRound(Math.max(0, (employee.totalHours || 0) - hours))
  swapRecalcOvertime(employee)
  return hours
}

// Puts a shift on a person's row (their row in the group for their role,
// else any row of theirs, else a new row in that group)
function swapGiveShift(snapshot, side, roleType, day, shift, hours) {
  const rows = swapRowsOf(snapshot, side.key)
  let row = rows.find(item => item.group.type === roleType) || rows[0]

  if (!row) {
    let group = snapshot.groups.find(item => item.type === roleType)
    if (!group) {
      group = { type: roleType, label: SCHEDULE_GROUPS[roleType], employees: [] }
      const order = Object.keys(SCHEDULE_GROUPS)
      snapshot.groups.push(group)
      snapshot.groups.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
    }
    const employee = {
      name: side.name,
      employeeNumber: side.employeeNumber || '',
      days: Object.fromEntries(SCHEDULE_DAY_KEYS.map(key => [key, []])),
      changed: Object.fromEntries(SCHEDULE_DAY_KEYS.map(key => [key, []])),
      hours: Object.fromEntries(SCHEDULE_DAY_KEYS.map(key => [key, 0])),
      totalHours: 0,
      ptoHours: 0,
      salaried: false,
      paidOvertimeHours: 0,
      approvedOvertimeHours: 0,
      withinApproval: true,
      unapprovedOvertimeHours: 0
    }
    group.employees.push(employee)
    row = { group, employee }
  }

  const employee = row.employee
  employee.days[day] = employee.days[day] || []
  employee.changed = employee.changed || {}
  employee.changed[day] = employee.changed[day] || []
  employee.hours = employee.hours || {}

  employee.days[day].push(shift)
  employee.changed[day].push(true)
  // Keep the day's shifts in time order
  const order = employee.days[day]
    .map((text, index) => ({ text, flag: employee.changed[day][index] === true, start: (shiftSpan(text) || { s: 0 }).s }))
    .sort((a, b) => a.start - b.start)
  employee.days[day] = order.map(item => item.text)
  employee.changed[day] = order.map(item => item.flag)

  employee.hours[day] = swapRound(Number(employee.hours[day] || 0) + hours)
  employee.totalHours = swapRound((employee.totalHours || 0) + hours)
  swapRecalcOvertime(employee)
}

// Drops rows left with no shifts and no paid time off, and empty groups
function swapTidy(snapshot) {
  for (const group of snapshot.groups) {
    group.employees = group.employees.filter(employee =>
      SCHEDULE_DAY_KEYS.some(day => ((employee.days && employee.days[day]) || []).length) ||
      Number(employee.ptoHours) > 0)
  }
  snapshot.groups = snapshot.groups.filter(group => group.employees.length)
}

function describeSwap(swap) {
  const { from, to } = swap
  const fromShift = `${swapDayLabel(swap.weekStart, from.day)} ${from.shift}`
  if (swap.type === 'giveaway') {
    return `${from.name} gives their ${fromShift} shift to ${to.name}.`
  }
  const toShift = `${swapDayLabel(swap.weekStart, to.day)} ${to.shift}`
  return `${from.name} and ${to.name} trade shifts: ${to.name} works ${from.name}'s ${fromShift} shift, ` +
    `and ${from.name} works ${to.name}'s ${toShift} shift.`
}

// Applies a swap to a copy of the snapshot. Returns { snapshot } or { error }.
function applySwapToSnapshot(snapshot, swap, options) {
  const copy = JSON.parse(JSON.stringify(snapshot))
  const error = swapProblem(copy, swap, options)
  if (error) return { error }

  const { from, to } = swap
  const fromFound = swapFindShift(copy, from.key, from.day, from.shift)
  const fromType = fromFound.group.type
  let toFound = null
  let toType = to.roleType
  if (swap.type === 'trade') {
    toFound = swapFindShift(copy, to.key, to.day, to.shift)
    toType = toFound.group.type
  }

  const fromHours = swapTakeShift(fromFound, from.day)
  const toHours = toFound ? swapTakeShift(toFound, to.day) : 0

  // The shift goes to the coworker's row for their own role (a manager
  // picking up an associate's shift keeps it on their manager row)
  swapGiveShift(copy, to, swap.type === 'trade' ? toType : to.roleType, from.day, from.shift, fromHours)
  if (toFound) swapGiveShift(copy, from, fromType, to.day, to.shift, toHours)
  swapTidy(copy)

  copy.adjustments = Array.isArray(copy.adjustments) ? copy.adjustments : []
  copy.adjustments.push({
    day: swapDayLabel(swap.weekStart, from.day),
    shift: from.shift,
    details: `Shift swap: ${describeSwap(swap)}`.slice(0, 300),
    reason: (swap.note || 'Shift swap approved').slice(0, 1000)
  })
  return { snapshot: copy }
}

// A swap approved earlier is kept when the week is submitted again: applied
// to the new version wherever the same shifts are still there
async function reapplyApprovedSwaps(store, weekStart, snapshot) {
  const swaps = await ShiftSwap.find({ store, weekStart, status: 'approved' })
    .sort({ 'decision.at': 1 })
    .lean()
  let current = snapshot
  let kept = 0
  for (const swap of swaps) {
    const result = applySwapToSnapshot(current, swap, { futureOnly: false })
    if (result.snapshot) {
      current = result.snapshot
      kept++
    }
  }
  return { snapshot: current, kept }
}

// Who someone is on the roster (role) and in the approved schedule
async function swapPeople(store, snapshot) {
  const roster = await getStoreRoster(store)
  const people = new Map()
  for (const entry of roster) {
    const key = scheduleEmails.personKeyOf(entry)
    people.set(key, { key, name: entry.name, employeeNumber: entry.employeeNumber, roleType: ROSTER_ROLE_TYPES[entry.role] || 'associate' })
  }
  for (const group of (snapshot && snapshot.groups) || []) {
    for (const employee of group.employees || []) {
      const key = scheduleEmails.personKeyOf(employee)
      if (!people.has(key)) {
        people.set(key, { key, name: employee.name, employeeNumber: String(employee.employeeNumber || '').trim(), roleType: group.type })
      }
    }
  }
  return people
}

const swapSide = (person, roleType, day = '', shift = '') => ({
  key: person.key,
  name: person.name,
  employeeNumber: person.employeeNumber || '',
  roleType,
  day,
  shift
})

// The store's managers, and the two employees' accounts, for the emails
async function swapRecipients(swap) {
  const users = await User.find({ accessStatus: 'approved', email: { $exists: true, $ne: '' } })
    .select('name email role stores rosterLinks emailVerified accessStatus')
    .lean()
  const list = []
  const add = (user, as) => {
    if (user && user.email && !list.some(item => item.user.email.toLowerCase() === user.email.toLowerCase())) {
      list.push({ user, as })
    }
  }
  add(scheduleEmails.accountFor(swap.store, swap.from, users), 'employee')
  add(scheduleEmails.accountFor(swap.store, swap.to, users), 'employee')
  users
    .filter(user => user.role === 'manager' && canAccessStore(user, swap.store))
    .forEach(user => add(user, 'manager'))
  return list
}

const SWAP_EMAIL_HEADLINES = {
  requested: swap => swap.type === 'trade' ? 'Shift trade requested' : 'Shift give-away requested',
  approved: () => 'Shift swap approved',
  denied: () => 'Shift swap denied',
  declined: () => 'Shift swap declined'
}

async function notifySwap(swap, event) {
  try {
    const recipients = await swapRecipients(swap)
    const baseUrl = getAppBaseUrl()
    const headline = SWAP_EMAIL_HEADLINES[event](swap)
    const subject = `${headline}: ${swap.store}, week of ${weekRangeText(swap.weekStart)}`

    const status = {
      requested: swap.status === 'awaiting-manager'
        ? 'Waiting for a manager to approve it.'
        : `Waiting for ${swap.to.name} to accept it, then for a manager to approve it.`,
      approved: `Approved by ${(swap.decision && swap.decision.by && swap.decision.by.name) || 'a manager'}. The schedule has been updated.`,
      denied: `Denied by ${(swap.decision && swap.decision.by && swap.decision.by.name) || 'a manager'}` +
        (swap.decision && swap.decision.note ? `: ${swap.decision.note}` : '.') + ' The schedule has not changed.',
      declined: `${swap.to.name} declined it. The schedule has not changed.`
    }[event]

    for (const { user, as } of recipients) {
      const link = as === 'manager'
        ? `${baseUrl}/time-off-requests`
        : `${baseUrl}${STORE_PAGES[swap.store].employeePath}?week=${swap.weekStart}`
      const action = as === 'manager'
        ? (event === 'requested' ? 'Approve or deny it on Time Off Requests' : 'Time Off Requests')
        : (event === 'requested' && swap.status === 'awaiting-coworker' && isViewersRow(user, swap.store, swap.to)
            ? 'Accept or decline it on your schedule page'
            : 'Your schedule page')
      const lines = [
        `Hi ${user.name},`,
        '',
        `${headline} at ${swap.store} for the week of ${weekRangeText(swap.weekStart)}:`,
        describeSwap(swap),
        ...(swap.note ? [`Note from ${swap.from.name}: ${swap.note}`] : []),
        '',
        status,
        '',
        `${action}: ${link}`,
        '',
        'Sent automatically from the Delaney App.'
      ]
      const text = lines.join('\n')
      const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.5;">` +
        lines.slice(0, -2).map(line => line ? `<p style="margin:0 0 6px;">${escapeHtml(line)}</p>` : '').join('') +
        `<p><a href="${escapeHtml(link)}">${escapeHtml(action)}</a></p>` +
        `<p style="margin-top:24px;color:#64748b;font-size:13px;">Sent automatically from the Delaney App.</p></div>`

      try {
        await sendUserEmail({ to: user.email, name: user.name, type: 'shift-swap', subject, text, html, link })
      } catch (err) {
        console.error(`[shift-swap] ${event} email to ${user.email} failed:`, err)
      }
    }
  } catch (err) {
    console.error(`[shift-swap] ${event} emails failed:`, err)
  }
}

const swapView = (swap, user) => ({
  id: String(swap._id),
  type: swap.type,
  status: swap.status,
  store: swap.store,
  weekStart: swap.weekStart,
  range: weekRangeText(swap.weekStart),
  description: describeSwap(swap),
  from: { name: swap.from.name, day: swapDayLabel(swap.weekStart, swap.from.day), shift: swap.from.shift },
  to: { name: swap.to.name, day: swap.to.day ? swapDayLabel(swap.weekStart, swap.to.day) : '', shift: swap.to.shift },
  note: swap.note || '',
  requestedAt: swap.createdAt,
  coworkerAccepted: Boolean(swap.coworkerAnswer && swap.coworkerAnswer.at && swap.status !== 'declined'),
  decisionBy: swap.decision && swap.decision.by && swap.decision.by.name,
  decisionNote: (swap.decision && swap.decision.note) || '',
  decidedAt: swap.decision && swap.decision.at,
  mine: Boolean(user && isViewersRow(user, swap.store, swap.from)),
  forMe: Boolean(user && isViewersRow(user, swap.store, swap.to))
})

// What the schedule page needs to offer swaps for one approved week
async function swapOptionsFor(user, store, doc) {
  if (!doc || !canStillReply(doc.weekStart)) return null
  const snapshot = doc.approved.snapshot
  const me = viewersScheduledPerson(user, store, doc)
  const today = storeToday()
  const people = await swapPeople(store, snapshot)

  const shiftsOf = key => {
    const list = []
    for (const { group, employee } of swapRowsOf(snapshot, key)) {
      SCHEDULE_DAY_KEYS.forEach(day => {
        if (swapDate(doc.weekStart, day) < today) return
        for (const shift of (employee.days && employee.days[day]) || []) {
          list.push({ day, label: swapDayLabel(doc.weekStart, day), shift, roleType: group.type })
        }
      })
    }
    return list.sort((a, b) => SCHEDULE_DAY_KEYS.indexOf(a.day) - SCHEDULE_DAY_KEYS.indexOf(b.day) ||
      (shiftSpan(a.shift) || { s: 0 }).s - (shiftSpan(b.shift) || { s: 0 }).s)
  }

  const myShifts = me ? shiftsOf(me.key) : []
  const coworkers = me
    ? [...people.values()]
        .filter(person => person.key !== me.key)
        .map(person => ({ key: person.key, name: person.name, roleType: person.roleType, shifts: shiftsOf(person.key) }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []

  return { myShifts, coworkers }
}

async function loadSwapContext(store, weekStart) {
  const doc = await PostedSchedule.findOne({ store, weekStart, 'approved.approvedAt': { $exists: true } })
    .select('store weekStart approved.snapshot approved.approvedAt pending.snapshot pending.submittedAt')
    .lean()
  return doc
}

// Request a swap (from the schedule page)
app.post('/api/shift-swaps', ...approvedApi, requireRoleApi('employee', 'manager'), async (req, res) => {
  try {
    const body = req.body || {}
    const store = getCanonicalStoreName(body.store)
    const weekStart = String(body.weekStart || '')
    if (!store || !canAccessStore(req.user, store) || !isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Schedule not found.' })
    }
    if (!canStillReply(weekStart)) {
      return res.status(400).json({ success: false, error: 'This week is over.' })
    }

    const type = body.type === 'trade' ? 'trade' : body.type === 'giveaway' ? 'giveaway' : ''
    const day = String(body.day || '')
    const shift = cleanText(body.shift, 60)
    const coworkerKey = cleanText(body.coworkerKey, 140)
    if (!type || !SCHEDULE_DAY_KEYS.includes(day) || !shift || !coworkerKey) {
      return res.status(400).json({ success: false, error: 'Choose your shift, a coworker, and whether it is a trade or a give-away.' })
    }

    const doc = await loadSwapContext(store, weekStart)
    const me = viewersScheduledPerson(req.user, store, doc)
    if (!me) return res.status(403).json({ success: false, error: "You don't have any shifts on this schedule." })

    const snapshot = doc.approved.snapshot
    const mine = swapFindShift(snapshot, me.key, day, shift)
    if (!mine) return res.status(400).json({ success: false, error: "That shift isn't yours on the approved schedule." })

    const people = await swapPeople(store, snapshot)
    const coworker = people.get(coworkerKey)
    if (!coworker || coworker.key === me.key) {
      return res.status(400).json({ success: false, error: 'Choose a coworker from the list.' })
    }

    const fromType = mine.group.type
    let toSide
    if (type === 'trade') {
      const toDay = String(body.coworkerDay || '')
      const toShift = cleanText(body.coworkerShift, 60)
      const theirs = SCHEDULE_DAY_KEYS.includes(toDay) ? swapFindShift(snapshot, coworker.key, toDay, toShift) : null
      if (!theirs) return res.status(400).json({ success: false, error: `Choose one of ${coworker.name}'s shifts to trade for.` })
      // Managers trade only with managers, in both directions
      if (!swapRoleAllowed(fromType, theirs.group.type) || !swapRoleAllowed(theirs.group.type, fromType)) {
        return res.status(400).json({ success: false, error: 'Managers can only trade shifts with other managers.' })
      }
      toSide = swapSide(coworker, theirs.group.type, toDay, toShift)
    } else {
      if (!swapRoleAllowed(fromType, coworker.roleType)) {
        return res.status(400).json({ success: false, error: 'A manager shift can only go to another manager.' })
      }
      toSide = swapSide(coworker, coworker.roleType)
    }

    const swap = {
      store,
      weekStart,
      type,
      from: swapSide({ key: me.key, name: me.name, employeeNumber: me.employeeNumber }, fromType, day, shift),
      to: toSide,
      note: cleanText(body.note, 500)
    }

    const problem = swapProblem(snapshot, swap)
    if (problem) return res.status(400).json({ success: false, error: problem })

    const open = await ShiftSwap.find({ store, weekStart, status: { $in: SWAP_OPEN } }).lean()
    if (open.some(item => item.from.key === me.key && item.from.day === day && item.from.shift === shift)) {
      return res.status(400).json({ success: false, error: 'You already have an open request for that shift. Cancel it first to ask someone else.' })
    }
    if (open.filter(item => item.from.key === me.key).length >= SWAP_MAX_OPEN_PER_PERSON) {
      return res.status(400).json({ success: false, error: 'You have too many open swap requests this week.' })
    }

    const created = await ShiftSwap.create({
      ...swap,
      status: 'awaiting-coworker',
      requestedBy: personRef(req.user)
    })
    console.log('Shift swap requested:', { store, weekStart, id: String(created._id), by: req.user.email })
    notifySwap(created.toObject(), 'requested')
    return res.json({ success: true, swap: swapView(created.toObject(), req.user) })
  } catch (err) {
    console.error('Shift swap request error:', err)
    return res.status(500).json({ success: false, error: 'The swap request could not be saved.' })
  }
})

// The coworker accepts or declines; the requester can cancel
async function answerSwap(req, res, action) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, error: 'Request not found.' })
    }
    const swap = await ShiftSwap.findById(req.params.id).lean()
    if (!swap || !canAccessStore(req.user, swap.store)) {
      return res.status(404).json({ success: false, error: 'Request not found.' })
    }

    if (action === 'cancel') {
      if (!isViewersRow(req.user, swap.store, swap.from)) {
        return res.status(403).json({ success: false, error: 'Only the person who asked can cancel it.' })
      }
      const result = await ShiftSwap.updateOne(
        { _id: swap._id, status: { $in: SWAP_OPEN } },
        { $set: { status: 'cancelled', decision: { by: personRef(req.user), at: new Date(), note: 'Cancelled' } } }
      )
      return result.modifiedCount
        ? res.json({ success: true })
        : res.status(409).json({ success: false, error: 'That request was already decided.' })
    }

    if (!isViewersRow(req.user, swap.store, swap.to)) {
      return res.status(403).json({ success: false, error: 'This request is for someone else.' })
    }
    if (action === 'accept') {
      const doc = await loadSwapContext(swap.store, swap.weekStart)
      const problem = doc ? swapProblem(doc.approved.snapshot, swap) : 'The schedule for that week is no longer posted.'
      if (problem) return res.status(400).json({ success: false, error: problem })
    }

    const updated = await ShiftSwap.findOneAndUpdate(
      { _id: swap._id, status: 'awaiting-coworker' },
      {
        $set: {
          status: action === 'accept' ? 'awaiting-manager' : 'declined',
          coworkerAnswer: { by: personRef(req.user), at: new Date() }
        }
      },
      { returnDocument: 'after' }
    ).lean()
    if (!updated) return res.status(409).json({ success: false, error: 'That request was already answered.' })

    if (action === 'decline') notifySwap(updated, 'declined')
    return res.json({ success: true })
  } catch (err) {
    console.error(`Shift swap ${action} error:`, err)
    return res.status(500).json({ success: false, error: 'Your answer could not be saved.' })
  }
}

app.post('/api/shift-swaps/:id/accept', ...approvedApi, (req, res) => answerSwap(req, res, 'accept'))
app.post('/api/shift-swaps/:id/decline', ...approvedApi, (req, res) => answerSwap(req, res, 'decline'))
app.post('/api/shift-swaps/:id/cancel', ...approvedApi, (req, res) => answerSwap(req, res, 'cancel'))

// A manager (not one of the two people swapping) or an admin decides
async function decideSwap(req, res, decision) {
  const back = '/time-off-requests'
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return redirectWithMessage(res, back, { error: 'Swap request not found.' })
    }
    const swap = await ShiftSwap.findById(req.params.id).lean()
    if (!swap || !SWAP_OPEN.includes(swap.status) || !canManageStore(req.user, swap.store)) {
      return redirectWithMessage(res, back, { error: 'Swap request not found or already decided.' })
    }
    if (req.user.role !== 'admin' &&
        (isViewersRow(req.user, swap.store, swap.from) || isViewersRow(req.user, swap.store, swap.to))) {
      return redirectWithMessage(res, back, { error: 'Another manager or an admin has to decide a swap you are part of.' })
    }

    const note = cleanText(req.body.note, 500)
    if (decision === 'denied' && !note) {
      return redirectWithMessage(res, back, { error: 'Enter a reason to deny the swap.' })
    }

    const now = new Date()
    const decided = { by: personRef(req.user), at: now, note }

    if (decision === 'approved') {
      const doc = await loadSwapContext(swap.store, swap.weekStart)
      if (!doc) return redirectWithMessage(res, back, { error: 'That week no longer has an approved schedule.' })

      const applied = applySwapToSnapshot(doc.approved.snapshot, swap)
      if (applied.error) {
        return redirectWithMessage(res, back, { error: `The swap can't be made: ${applied.error} Deny it, or fix the schedule first.` })
      }

      // Claim the request first, so two managers can't both apply it
      const claimed = await ShiftSwap.findOneAndUpdate(
        { _id: swap._id, status: { $in: SWAP_OPEN } },
        { $set: { status: 'approved', decision: decided } },
        { returnDocument: 'after' }
      ).lean()
      if (!claimed) return redirectWithMessage(res, back, { error: 'That swap was already decided.' })

      const set = {
        'approved.snapshot': applied.snapshot,
        'approved.approvedAt': now,
        'approved.approvedBy': personRef(req.user)
      }
      // A version waiting for approval gets the swap too, if it fits
      if (doc.pending && doc.pending.snapshot) {
        const pending = applySwapToSnapshot(doc.pending.snapshot, swap, { futureOnly: false })
        if (pending.snapshot) set['pending.snapshot'] = pending.snapshot
      }

      const result = await PostedSchedule.updateOne(
        { _id: doc._id, 'approved.approvedAt': doc.approved.approvedAt },
        { $set: set }
      )
      if (!result.modifiedCount) {
        // The schedule changed in the meantime: put the request back
        await ShiftSwap.updateOne({ _id: swap._id }, { $set: { status: swap.status }, $unset: { decision: 1 } })
        return redirectWithMessage(res, back, { error: 'The schedule changed while approving. Try again.' })
      }

      refreshWeekHours(swap.store, swap.weekStart)
      console.log('Shift swap approved:', { store: swap.store, weekStart: swap.weekStart, id: String(swap._id), by: req.user.email })
      notifySwap(claimed, 'approved')
      return redirectWithMessage(res, back, { message: `Approved: ${describeSwap(swap)} The schedule is updated.` })
    }

    const denied = await ShiftSwap.findOneAndUpdate(
      { _id: swap._id, status: { $in: SWAP_OPEN } },
      { $set: { status: 'denied', decision: decided } },
      { returnDocument: 'after' }
    ).lean()
    if (!denied) return redirectWithMessage(res, back, { error: 'That swap was already decided.' })
    notifySwap(denied, 'denied')
    return redirectWithMessage(res, back, { message: `Denied the swap between ${swap.from.name} and ${swap.to.name}.` })
  } catch (err) {
    console.error('Shift swap decision error:', err)
    return redirectWithMessage(res, back, { error: 'The swap could not be decided.' })
  }
}

app.post('/shift-swaps/:id/approve', ...approvedPage, requireRole('manager'), (req, res) => decideSwap(req, res, 'approved'))
app.post('/shift-swaps/:id/deny', ...approvedPage, requireRole('manager'), (req, res) => decideSwap(req, res, 'denied'))

// ------------------------
// CALENDAR DOWNLOAD (.ics)
// ------------------------
//
// An employee's own shifts for one week (the week shown on their schedule
// page; next week if none is given), from the approved schedule, as a
// standard calendar
// file that Google Calendar, Outlook and Apple Calendar can import. Times
// are store-local (America/New_York). Each shift has a stable UID, so
// re-importing an updated week updates events instead of duplicating them
// in calendars that support that.

const ICS_TIME_ZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:America/New_York',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'TZNAME:EDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'TZNAME:EST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE'
]

// '9:30 PM' -> minutes after midnight
function clockTextToMinutes(text) {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(text || '').trim())
  if (!match) return null
  let hours = Number(match[1]) % 12
  if (match[3].toUpperCase() === 'PM') hours += 12
  return hours * 60 + Number(match[2])
}

// '2026-09-29' + 570 minutes -> '20260929T093000' (minutes may pass midnight)
function icsLocalDateTime(ymd, minutes) {
  const date = addDaysYmd(ymd, Math.floor(minutes / 1440))
  const inDay = ((minutes % 1440) + 1440) % 1440
  return date.replace(/-/g, '') + 'T' +
    String(Math.floor(inDay / 60)).padStart(2, '0') +
    String(inDay % 60).padStart(2, '0') + '00'
}

const icsText = value => String(value ?? '')
  .replace(/\\/g, '\\\\')
  .replace(/;/g, '\\;')
  .replace(/,/g, '\\,')
  .replace(/\r?\n/g, '\\n')

// Lines longer than 75 characters continue on the next line after a space
function foldIcsLine(line) {
  const parts = []
  let rest = line
  while (rest.length > 75) {
    parts.push(rest.slice(0, 75))
    rest = ' ' + rest.slice(75)
  }
  parts.push(rest)
  return parts.join('\r\n')
}

// Every shift in a posted schedule's approved version, parsed from its
// "9:00 AM to 5:00 PM" text. start/end are minutes after midnight of `date`
// (end passes 1440 for shifts that finish after midnight). Shared by the
// calendar download and the Paychex export so both read shifts the same way.
function approvedScheduleShifts(doc) {
  const shifts = []
  const snapshot = doc && doc.approved && doc.approved.snapshot

  for (const group of (snapshot && snapshot.groups) || []) {
    for (const employee of group.employees || []) {
      SCHEDULE_DAY_KEYS.forEach((day, index) => {
        const date = addDaysYmd(doc.weekStart, index)

        for (const shift of (employee.days && employee.days[day]) || []) {
          const [startText, endText] = String(shift).split(' to ')
          const start = clockTextToMinutes(startText)
          let end = clockTextToMinutes(endText)
          if (start == null || end == null) continue
          if (end <= start) end += 1440 // ends after midnight

          shifts.push({ group, employee, date, start, end, shift })
        }
      })
    }
  }

  return shifts.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)
}

const scheduleRoleLabel = type =>
  SCHEDULE_GROUPS[type] ? SCHEDULE_GROUPS[type].replace(/s$/, '') : ''

// The viewer's shifts in approved schedules, as calendar events
async function collectMyShifts(user, weekStarts) {
  const stores = userStores(user)
  const docs = await PostedSchedule.find({
    store: { $in: stores },
    weekStart: { $in: weekStarts },
    'approved.approvedAt': { $exists: true }
  })
    .select('store weekStart approved.snapshot.groups')
    .lean()

  const events = []

  for (const doc of docs) {
    for (const { group, employee, date, start, end, shift } of approvedScheduleShifts(doc)) {
      if (!isViewersRow(user, doc.store, employee)) continue

      events.push({
        uid: `${doc.store}-${date}-${start}-${end}-${employee.employeeNumber || employee.name}`
          .replace(/[^A-Za-z0-9-]/g, '') + '@delaney-schedule',
        store: doc.store,
        role: scheduleRoleLabel(group.type),
        date,
        start,
        end,
        shift,
        weekStart: doc.weekStart
      })
    }
  }

  return events.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)
}

function buildIcs(events) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Delaney App//Schedule//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Delaney work schedule',
    'X-WR-TIMEZONE:America/New_York',
    ...ICS_TIME_ZONE
  ]

  for (const event of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${event.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=America/New_York:${icsLocalDateTime(event.date, event.start)}`,
      `DTEND;TZID=America/New_York:${icsLocalDateTime(event.date, event.end)}`,
      `SUMMARY:${icsText(`Work: ${event.store}${event.role ? ` (${event.role})` : ''}`)}`,
      `LOCATION:${icsText(`Delaney ${event.store}`)}`,
      `DESCRIPTION:${icsText(`Scheduled shift ${event.shift}. From the approved schedule for the week of ${weekRangeText(event.weekStart)}.`)}`,
      'END:VEVENT'
    )
  }

  lines.push('END:VCALENDAR')
  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}

// One week's shifts: ?week=<Monday> (the week shown on the schedule page),
// or next week without it
app.get('/my-schedule.ics', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  try {
    const requested = String(req.query.week || '')
    const weekStart = isMonday(requested)
      ? requested
      : addDaysYmd(mondayOf(storeToday()), 7)
    const events = await collectMyShifts(req.user, [weekStart])

    if (!events.length) {
      return res.status(404).send(
        '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>No shifts</title></head><body style="font-family:sans-serif;padding:40px;">' +
        `<h1>No shifts to add</h1><p>${escapeHtml(
          `You have no shifts in an approved schedule for the week of ${weekRangeText(weekStart)}. ` +
          'It may not have been posted yet.')}</p>` +
        `<p><a href="${escapeHtml(homePathFor(req.user))}">Back to my schedule</a></p></body></html>`
      )
    }

    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="delaney-shifts-week-of-${weekStart}.ics"`,
      'Cache-Control': 'no-store'
    })
    return res.send(buildIcs(events))
  } catch (err) {
    console.error('Calendar download error:', err)
    return res.status(500).send('The calendar file could not be created.')
  }
})

// ------------------------
// DAILY RESPONSIBILITIES (from the store's daily task board)
// ------------------------
//
// The task board works out who does what each day and uploads it here; each
// employee then sees their own tasks next to their shift on their schedule
// page. Only tasks with a person's name on them are sent. Stores listed in
// DAILY_RESPONSIBILITY_STORES accept uploads.
//
// PUT /api/daily-responsibilities
//   Authorization: Bearer <the store's Excel upload token> (or an admin login)
//   { store, weekStart: "YYYY-MM-DD" (a Monday),
//     days: { "YYYY-MM-DD": [ { employeeNumber, name, section, task, time, note, role } ] } }
// Replaces everything uploaded for that store and week.

const DAILY_RESPONSIBILITY_STORES = ['Branford']
const MAX_RESPONSIBILITY_ITEMS = 5000

// Replaces a store's tasks for one week with body.days. Used by the upload
// below and by the task board page. Returns { status, body } to send.
async function saveWeekResponsibilities(store, body, by) {
      const weekStart = String(body.weekStart || '')

      if (!DAILY_RESPONSIBILITY_STORES.includes(store)) {
        return { status: 400, body: { success: false, error: `Daily responsibilities aren't set up for ${store} yet.` } }
      }
      if (!isMonday(weekStart)) {
        return { status: 400, body: { success: false, error: 'weekStart must be the Monday the week starts on (YYYY-MM-DD).' } }
      }

      const days = body.days && typeof body.days === 'object' && !Array.isArray(body.days) ? body.days : null
      if (!days) {
        return { status: 400, body: { success: false, error: 'Send the tasks in "days": { "YYYY-MM-DD": [ … ] }.' } }
      }

      const weekDates = SCHEDULE_DAY_KEYS.map((_, index) => addDaysYmd(weekStart, index))
      const byPerson = new Map() // "date|employeeNumber" -> record
      const errors = []
      let itemCount = 0

      for (const [date, entries] of Object.entries(days)) {
        if (!weekDates.includes(date)) {
          errors.push({ date, error: `${date} isn't in the week of ${weekStart}.` })
          continue
        }
        if (!Array.isArray(entries)) {
          errors.push({ date, error: 'Each day must be a list of tasks.' })
          continue
        }

        entries.forEach((entry, index) => {
          const employeeNumber = cleanText(entry && entry.employeeNumber, 32)
          const task = cleanText(entry && entry.task, 200)
          if (!employeeNumber || !task) {
            errors.push({ date, item: index + 1, error: 'Each task needs an employeeNumber and a task.' })
            return
          }
          if (++itemCount > MAX_RESPONSIBILITY_ITEMS) return

          const key = `${date}|${employeeNumber}`
          if (!byPerson.has(key)) {
            byPerson.set(key, {
              store,
              weekStart,
              date,
              employeeNumber,
              employeeName: cleanText(entry.name, 100),
              items: []
            })
          }
          byPerson.get(key).items.push({
            section: cleanText(entry.section, 60),
            task,
            time: cleanText(entry.time, 60),
            note: cleanText(entry.note, 500),
            role: cleanText(entry.role, 60)
          })
        })
      }

      if (itemCount > MAX_RESPONSIBILITY_ITEMS) {
        return { status: 400, body: { success: false, error: `Send at most ${MAX_RESPONSIBILITY_ITEMS} tasks per week.` } }
      }

      // The upload is the whole week: replace what was there
      await DailyResponsibility.deleteMany({ store, weekStart })
      if (byPerson.size) await DailyResponsibility.insertMany([...byPerson.values()])

      // Employee numbers not on the store's roster won't show to anyone
      const roster = await getStoreRoster(store)
      const rosterNumbers = new Set(roster.map(person => person.employeeNumber))
      const unmatched = [...new Set([...byPerson.values()]
        .filter(record => !rosterNumbers.has(record.employeeNumber))
        .map(record => `${record.employeeNumber}${record.employeeName ? ` (${record.employeeName})` : ''}`))]

      console.log('Daily responsibilities saved:', {
        store, weekStart, people: byPerson.size, tasks: itemCount, by
      })

      return {
        status: 200,
        body: {
          success: true,
          store,
          weekStart,
          saved: { days: new Set([...byPerson.values()].map(record => record.date)).size, people: byPerson.size, tasks: itemCount },
          errors,
          notOnRoster: unmatched
        }
      }
}

// Registered further down, after adminOrExcelUpload is defined
async function uploadDailyResponsibilities(req, res) {
    try {
      const result = await saveWeekResponsibilities(
        req.storeName,
        req.body || {},
        req.excelClient ? req.excelClient.clientId : req.user.email
      )
      return res.status(result.status).json(result.body)
    } catch (err) {
      console.error('Daily responsibilities upload error:', err)
      return res.status(500).json({ success: false, error: 'The daily responsibilities could not be saved.' })
    }
}

// The section order on the task board
const RESPONSIBILITY_SECTION_ORDER = ['Opening', 'Throughout the day', 'Closing', 'Scheduled for today']

// The viewer's own tasks for a week, by date ({} if none or not set up).
// Matched by their roster link's employee number, or by name if not linked.
async function myResponsibilities(user, store, weekStart) {
  if (!DAILY_RESPONSIBILITY_STORES.includes(store)) return null

  const link = (user.rosterLinks || []).find(item => item.store === store)
  const filter = link && link.employeeNumber
    ? { store, weekStart, employeeNumber: link.employeeNumber }
    : { store, weekStart, employeeName: new RegExp(`^${String(user.name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }

  if (!filter.employeeNumber && !String(user.name || '').trim()) return {}

  const records = await DailyResponsibility.find(filter).lean()
  const sectionRank = section => {
    const index = RESPONSIBILITY_SECTION_ORDER.indexOf(section)
    return index === -1 ? RESPONSIBILITY_SECTION_ORDER.length : index
  }

  return Object.fromEntries(records.map(record => [
    record.date,
    // Keep the board's order within a section
    record.items
      .map((item, index) => ({ ...item, index }))
      .sort((a, b) => sectionRank(a.section) - sectionRank(b.section) || a.index - b.index)
  ]))
}

// A week's tasks for the schedule email and the reply page: null when the
// store has no task board, else { built, records }. "Built" means the board
// has sent tasks for the schedule as approved now (sent at or after the last
// approval); a week with records but no board send (the old upload) counts too.
async function loadWeekTasks(store, weekStart, approvedAt) {
  if (!DAILY_RESPONSIBILITY_STORES.includes(store)) return null
  const [records, board] = await Promise.all([
    DailyResponsibility.find({ store, weekStart }).lean(),
    TaskBoard.findOne({ store }).select(`published.${weekStart}`).lean()
  ])
  const sent = board && board.published && board.published[weekStart]
  const built = sent && sent.at
    ? !approvedAt || new Date(sent.at) >= new Date(approvedAt)
    : records.length > 0
  return { built, records: built ? records : [] }
}

// ------------------------
// DAILY TASK BOARD (managers and admins; views/task-board.ejs)
// ------------------------
//
// Built into the app for the stores in DAILY_RESPONSIBILITY_STORES. It reads
// the week's approved schedule, the roster and the store hours directly,
// saves its settings and day checklists here (models/TaskBoard.js), and
// whenever a week with an approved schedule is opened or changed it sends
// each person's tasks to their schedule page (the same records the upload
// above writes).

const taskBoardPath = store => `${STORE_PAGES[store].mapPath}/tasks`
const TASK_BOARD_KEY = /^[A-Za-z0-9_-]{1,64}$/
const TASK_BOARD_SETTINGS_MAX = 200 * 1024
const TASK_BOARD_DOW = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const minutesToHHMM = minutes =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

// The week's shifts by date from the approved snapshot:
// { 'YYYY-MM-DD': [{ name, employeeNumber, start: 'HH:MM', end: 'HH:MM' }] }
function taskBoardShifts(snapshot, weekStart) {
  const shifts = {}
  SCHEDULE_DAY_KEYS.forEach((day, index) => { shifts[addDaysYmd(weekStart, index)] = [] })

  for (const person of scheduleEmails.scheduledPeople(snapshot)) {
    SCHEDULE_DAY_KEYS.forEach((day, index) => {
      for (const shift of person.days[day] || []) {
        const [startText, endText] = String(shift).split(' to ')
        const start = clockTextToMinutes(startText)
        let end = clockTextToMinutes(endText)
        if (start == null || end == null) continue
        if (end <= start) end += 24 * 60
        shifts[addDaysYmd(weekStart, index)].push({
          name: person.name,
          employeeNumber: person.employeeNumber,
          start: minutesToHHMM(start),
          end: minutesToHHMM(end)
        })
      }
    })
  }
  return shifts
}

// { mon: { open, close, closed }, ... } from the Store Hours page; days
// not set there come back blank and the page uses its own defaults
async function taskBoardHours(store) {
  const view = storeHoursView(await StoreHours.findOne({ store }).lean())
  return Object.fromEntries(SCHEDULE_DAY_KEYS.map((day, index) => [TASK_BOARD_DOW[index], view[day]]))
}

// A settings patch -> { set: { 'settings.a.b': value } } or { error }.
// Objects are merged key by key; arrays and plain values replace.
function taskBoardSettingsSet(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { error: 'Send the change as an object.' }
  if (JSON.stringify(patch).length > TASK_BOARD_SETTINGS_MAX) return { error: 'That change is too large.' }

  const set = {}
  const walk = (value, path, depth) => {
    for (const [key, inner] of Object.entries(value)) {
      if (!TASK_BOARD_KEY.test(key)) throw new Error(`"${key}" isn't an allowed name.`)
      const next = `${path}.${key}`
      if (inner && typeof inner === 'object' && !Array.isArray(inner) && Object.keys(inner).length && depth < 4) {
        walk(inner, next, depth + 1)
      } else {
        set[next] = inner === undefined ? null : inner
      }
    }
  }
  try {
    walk(patch, 'settings', 0)
  } catch (err) {
    return { error: err.message }
  }
  if (!Object.keys(set).length) return { error: 'Nothing to change.' }
  return { set }
}

// One row's change on a day's checklist -> { fields } or { error }. Sign-off
// is always recorded as the person logged in.
function taskBoardRowFields(rowId, patch, user) {
  if (!TASK_BOARD_KEY.test(rowId)) return { error: 'Unknown task.' }
  if (!patch || typeof patch !== 'object') return { error: 'Send the change as an object.' }

  const fields = {}
  const at = name => `rows.${rowId}.${name}`

  if ('people' in patch) {
    if (patch.people !== null && !Array.isArray(patch.people)) return { error: 'people must be a list of names.' }
    fields[at('people')] = patch.people === null
      ? null
      : [...new Set(patch.people.map(name => cleanText(name, 100)).filter(Boolean))].slice(0, 30)
  }
  if ('done' in patch) {
    fields[at('done')] = patch.done === true
    const doneAt = String(patch.doneAt || '')
    fields[at('doneAt')] = patch.done === true && /^\d{2}:\d{2}$/.test(doneAt) ? doneAt : null
  }
  if ('score' in patch) {
    const score = patch.score
    if (score !== null && ![0, 1, 2, 3].includes(score)) return { error: 'Score must be 0 to 3.' }
    fields[at('score')] = score
  }
  if ('signed' in patch) {
    fields[at('signedBy')] = patch.signed === true ? cleanText(user.name || user.email, 100) : null
    fields[at('signedAt')] = patch.signed === true ? new Date().toISOString() : null
  }
  if (!Object.keys(fields).length) return { error: 'Nothing to change.' }
  return { fields }
}

const taskBoardStoreCheck = (req, res, next) => {
  if (!DAILY_RESPONSIBILITY_STORES.includes(req.storeName)) {
    return res.status(400).json({ success: false, error: `The daily task board isn't set up for ${req.storeName}.` })
  }
  next()
}
const taskBoardApi = [...managerApi, requireStoreFromRequest(storeFromQueryOrBody), taskBoardStoreCheck]

for (const store of DAILY_RESPONSIBILITY_STORES) {
  app.get(taskBoardPath(store), ...managerPage(store), (req, res) => {
    res.render('task-board.ejs', {
      user: req.user,
      store,
      mapPath: STORE_PAGES[store].mapPath,
      schedulePath: STORE_PAGES[store].schedulePath,
      today: storeToday()
    })
  })
}

// Everything the board shows for one week
app.get('/api/task-board', ...taskBoardApi, async (req, res) => {
  try {
    const store = req.storeName
    const requested = String(req.query.week || '')
    const weekStart = isMonday(requested) ? requested : mondayOf(storeToday())
    const weekEnd = addDaysYmd(weekStart, 6)
    const currentMonday = mondayOf(storeToday())

    const [board, days, doc, roster, hours, approvedWeeks] = await Promise.all([
      TaskBoard.findOne({ store }).lean(),
      TaskBoardDay.find({ store, date: { $gte: weekStart, $lte: weekEnd } }).lean(),
      PostedSchedule.findOne({ store, weekStart, 'approved.approvedAt': { $exists: true } })
        .select('approved.snapshot.groups approved.approvedAt')
        .lean(),
      getStoreRoster(store),
      taskBoardHours(store),
      PostedSchedule.find({ store, 'approved.approvedAt': { $exists: true } })
        .select('weekStart approved.approvedAt')
        .sort({ weekStart: -1 })
        .limit(26)
        .lean()
    ])

    const published = (board && board.published) || {}
    const shifts = doc ? taskBoardShifts(doc.approved.snapshot, weekStart) : null

    // The roster, plus anyone on this week's schedule who isn't on it
    const employees = roster.map(person => ({ name: person.name, employeeNumber: person.employeeNumber, role: person.role }))
    const known = new Set(employees.map(person => person.name))
    if (doc) {
      for (const person of scheduleEmails.scheduledPeople(doc.approved.snapshot)) {
        if (known.has(person.name)) continue
        known.add(person.name)
        employees.push({
          name: person.name,
          employeeNumber: person.employeeNumber,
          role: /manager/i.test(person.groups.join(' ')) ? 'Manager' : /cashier/i.test(person.groups.join(' ')) ? 'Cashier' : 'Associate'
        })
      }
    }

    // Approved weeks (this week on) whose tasks haven't been sent since
    // their latest approval
    const needsTasks = approvedWeeks
      .filter(week => week.weekStart >= currentMonday)
      .filter(week => {
        const sent = published[week.weekStart]
        return !sent || !sent.at || new Date(sent.at) < new Date(week.approved.approvedAt)
      })
      .map(week => ({ weekStart: week.weekStart, range: weekRangeText(week.weekStart) }))
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart))

    return res.json({
      success: true,
      store,
      weekStart,
      settings: (board && board.settings) || {},
      days: Object.fromEntries(days.map(day => [day.date, { date: day.date, rows: day.rows || {} }])),
      shifts,
      approvedAt: doc ? doc.approved.approvedAt : null,
      employees: employees.sort((a, b) => a.name.localeCompare(b.name)),
      hours,
      scheduleWeeks: approvedWeeks.map(week => week.weekStart),
      published: published[weekStart] || null,
      needsTasks
    })
  } catch (err) {
    console.error('Task board load error:', err)
    return res.status(500).json({ success: false, error: 'The task board could not be loaded.' })
  }
})

// Body: { store, patch: { assign: { lights: { mon: ['Name'] } }, ... } }
app.patch('/api/task-board/settings', ...taskBoardApi, async (req, res) => {
  try {
    const cleaned = taskBoardSettingsSet(req.body && req.body.patch)
    if (cleaned.error) return res.status(400).json({ success: false, error: cleaned.error })

    await TaskBoard.updateOne(
      { store: req.storeName },
      { $set: cleaned.set, $setOnInsert: { store: req.storeName } },
      { upsert: true, strict: false }
    )
    return res.json({ success: true })
  } catch (err) {
    console.error('Task board settings save error:', err)
    return res.status(500).json({ success: false, error: 'That change could not be saved.' })
  }
})

// Body: { store, date, rows: { rowId: { people, done, doneAt, score, signed } } }
app.patch('/api/task-board/day', ...taskBoardApi, async (req, res) => {
  try {
    const date = String((req.body && req.body.date) || '')
    const rows = req.body && req.body.rows
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseYmd(date)) {
      return res.status(400).json({ success: false, error: 'A valid date is required.' })
    }
    if (!rows || typeof rows !== 'object' || Array.isArray(rows) || Object.keys(rows).length > 200) {
      return res.status(400).json({ success: false, error: 'Send the changes in "rows".' })
    }

    const set = {}
    for (const [rowId, patch] of Object.entries(rows)) {
      const cleaned = taskBoardRowFields(rowId, patch, req.user)
      if (cleaned.error) return res.status(400).json({ success: false, error: cleaned.error })
      Object.assign(set, cleaned.fields)
    }

    const saved = await TaskBoardDay.findOneAndUpdate(
      { store: req.storeName, date },
      { $set: set, $setOnInsert: { store: req.storeName, date, weekStart: mondayOf(date) } },
      { upsert: true, returnDocument: 'after', strict: false }
    ).lean()

    return res.json({ success: true, rows: saved.rows || {} })
  } catch (err) {
    console.error('Task board day save error:', err)
    return res.status(500).json({ success: false, error: 'That change could not be saved.' })
  }
})

// Sends the week's tasks to employees' schedule pages. Only for a week
// with an approved schedule. Body: { store, weekStart, days } as the upload
app.put('/api/task-board/publish', ...taskBoardApi, async (req, res) => {
  try {
    const store = req.storeName
    const weekStart = String((req.body && req.body.weekStart) || '')
    const approved = isMonday(weekStart) && await PostedSchedule.exists({ store, weekStart, 'approved.approvedAt': { $exists: true } })
    if (!approved) {
      return res.status(400).json({ success: false, error: "That week's schedule isn't approved yet." })
    }

    const result = await saveWeekResponsibilities(store, req.body || {}, req.user.email)
    if (result.status === 200) {
      const sent = { at: new Date().toISOString(), by: cleanText(req.user.name || req.user.email, 100) }
      await TaskBoard.updateOne(
        { store },
        { $set: { [`published.${weekStart}`]: sent }, $setOnInsert: { store } },
        { upsert: true, strict: false }
      )
      result.body.published = sent
    }
    return res.status(result.status).json(result.body)
  } catch (err) {
    console.error('Task board publish error:', err)
    return res.status(500).json({ success: false, error: "The week's tasks could not be sent to employees." })
  }
})

// Employees: approved schedules only, with a week picker
for (const store of STORE_LIST) {
  app.get(
    STORE_PAGES[store].employeePath,
    ...approvedPage,
    requireRole('employee', 'manager'),
    requireStore(store),
    async (req, res) => {
      try {
        const currentMonday = mondayOf(storeToday())
        const nextMonday = addDaysYmd(currentMonday, 7)

        const approvedWeeks = (await PostedSchedule.find({
          store,
          'approved.approvedAt': { $exists: true }
        })
          .select('weekStart')
          .sort({ weekStart: -1 })
          .limit(52)
          .lean()
        ).map(doc => doc.weekStart)

        // Current and next week are always listed, posted or not
        const weekStarts = [...new Set([nextMonday, currentMonday, ...approvedWeeks])]
          .sort()
          .reverse()

        const requested = String(req.query.week || '')
        const selected = weekStarts.includes(requested)
          ? requested
          : currentMonday

        const doc = await PostedSchedule.findOne({
          store,
          weekStart: selected,
          'approved.approvedAt': { $exists: true }
        })
          .select('approved.snapshot.groups approved.approvedAt')
          .lean()

        // Names and times only; "me" marks the viewer's own row, found by
        // their roster link (or, if not linked, by exact name)
        const allGroups = doc
          ? doc.approved.snapshot.groups.map(group => ({
              label: group.label,
              employees: group.employees.map(employee => ({
                name: employee.name,
                days: employee.days,
                me: isViewersRow(req.user, store, employee)
              }))
            }))
          : []

        // Employees see only their own shifts; managers see everyone. The
        // other rows are left out here so they never reach the browser.
        const onlyMine = req.user.role === 'employee'
        const groups = onlyMine
          ? allGroups
              .map(group => ({ ...group, employees: group.employees.filter(employee => employee.me) }))
              .filter(group => group.employees.length)
          : allGroups

        // The viewer's week, day by day: their shift(s) and their tasks from
        // the daily task board (stores that use it)
        const responsibilities = await myResponsibilities(req.user, store, selected)
        const myRows = allGroups.flatMap(group => group.employees.filter(employee => employee.me))
        const myDays = responsibilities === null
          ? null
          : SCHEDULE_DAY_KEYS.map((day, index) => {
              const date = addDaysYmd(selected, index)
              return {
                date,
                label: formatYmd(date, { weekday: 'long', month: 'short', day: 'numeric' }),
                shifts: myRows.flatMap(row => (row.days && row.days[day]) || []),
                items: responsibilities[date] || []
              }
            })

        // "Can you work these hours?" for the viewer's own shifts
        const myPerson = viewersScheduledPerson(req.user, store, doc)
        const myReply = myPerson
          ? await ScheduleReply.findOne({ store, weekStart: selected, personKey: myPerson.key }).lean()
          : null

        // Shift swaps: the viewer's requests, ones waiting for them, and
        // what they can offer (open weeks only)
        const swapOptions = await swapOptionsFor(req.user, store, doc)
        const weekSwaps = doc
          ? (await ShiftSwap.find({ store, weekStart: selected }).sort({ createdAt: -1 }).lean())
              .map(swap => swapView(swap, req.user))
              .filter(swap => swap.mine || swap.forMe)
          : []

        res.render('employee-schedule.ejs', {
          swaps: doc
            ? {
                options: swapOptions,
                mine: weekSwaps.filter(swap => swap.mine),
                forMe: weekSwaps.filter(swap => swap.forMe && !swap.mine)
              }
            : null,
          confirm: myPerson
            ? { canReply: canStillReply(selected), reply: replyView(myReply, myPerson) }
            : null,
          user: req.user,
          store,
          weeks: weekStarts.map(weekStart => ({
            weekStart,
            label: weekLabel(weekStart, currentMonday),
            range: weekRangeText(weekStart)
          })),
          selectedWeek: {
            weekStart: selected,
            label: weekLabel(selected, currentMonday),
            range: weekRangeText(selected)
          },
          // Shifts only: adjustment reasons are for managers and admins
          groups,
          onlyMine,
          myDays,
          posted: Boolean(doc),
          dayKeys: SCHEDULE_DAY_KEYS,
          showHomeLink: homePathFor(req.user) !== STORE_PAGES[store].employeePath
        })
      } catch (err) {
        console.error(`${store} employee schedule error:`, err)
        res.status(500).send('Error loading schedule')
      }
    }
  )
}

// ------------------------
// MY REQUESTS PAGES
// ------------------------

function getExcelClients() {
  return [
    {
      clientId: 'hamden-attendance-workbook',
      store: 'Hamden',
      token: String(
        process.env.EXCEL_TOKEN_HAMDEN || ''
      ).trim()
    },
    {
      clientId: 'new-milford-attendance-workbook',
      store: 'New Milford',
      token: String(
        process.env.EXCEL_TOKEN_NEW_MILFORD || ''
      ).trim()
    },
    {
      clientId: 'stratford-attendance-workbook',
      store: 'Stratford',
      token: String(
        process.env.EXCEL_TOKEN_STRATFORD || ''
      ).trim()
    },
    {
      clientId: 'new-haven-attendance-workbook',
      store: 'New Haven',
      token: String(
        process.env.EXCEL_TOKEN_NEW_HAVEN || ''
      ).trim()
    },

    {clientId: 'branford-attendance-workbook',
      store: 'Branford',
      token: String(
        process.env.EXCEL_TOKEN_BRANFORD || ''
        ).trim()
    }
  ].filter(client => client.token)
}

function secureTokenEquals(
  suppliedToken,
  expectedToken
) {
  const suppliedBuffer = Buffer.from(
    String(suppliedToken || ''),
    'utf8'
  )

  const expectedBuffer = Buffer.from(
    String(expectedToken || ''),
    'utf8'
  )

  if (
    suppliedBuffer.length !==
    expectedBuffer.length
  ) {
    return false
  }

  return crypto.timingSafeEqual(
    suppliedBuffer,
    expectedBuffer
  )
}

function requireExcelClient(req, res, next) {
  try {
    const authorization = String(
      req.headers.authorization || ''
    ).trim()

    if (
      !authorization.startsWith('Bearer ')
    ) {
      return res.status(401).json({
        success: false,
        error:
          'A valid Excel authorization token is required.'
      })
    }

    const suppliedToken =
      authorization.slice(7).trim()

    if (!suppliedToken) {
      return res.status(401).json({
        success: false,
        error:
          'A valid Excel authorization token is required.'
      })
    }

    const clients = getExcelClients()

    const client = clients.find(candidate =>
      secureTokenEquals(
        suppliedToken,
        candidate.token
      )
    )

    if (!client) {
      return res.status(401).json({
        success: false,
        error:
          'The Excel authorization token is invalid.'
      })
    }

    req.excelClient = {
      clientId: client.clientId,
      store: client.store
    }

    next()
  } catch (err) {
    console.error(
      'Excel authentication error:',
      err
    )

    return res.status(401).json({
      success: false,
      error:
        'Excel authentication failed.'
    })
  }
}
// Upload routes used by both the Schedule page (logged-in manager) and the
// store workbooks (Excel token). A matching Excel token may only write its
// own store; without one the request falls through to the manager checks.
function optionalExcelClient(getStore) {
  return (req, res, next) => {
    const authorization = String(req.headers.authorization || '').trim()
    if (!authorization.startsWith('Bearer ')) return next()

    const suppliedToken = authorization.slice(7).trim()
    const client = suppliedToken && getExcelClients().find(candidate =>
      secureTokenEquals(suppliedToken, candidate.token)
    )
    if (!client) return next()

    const store = getCanonicalStoreName(getStore(req))
    if (store !== client.store) {
      return res.status(403).json({
        success: false,
        error: `This workbook's token is for ${client.store}, not ${store || 'an unknown store'}.`
      })
    }

    req.excelClient = { clientId: client.clientId, store: client.store }
    req.storeName = store
    next()
  }
}

// Skips a middleware once optionalExcelClient has authenticated the request
const unlessExcel = middleware => (req, res, next) =>
  req.excelClient ? next() : middleware(req, res, next)

// Logged-in manager for the store, or that store's workbook
const managerOrExcelUpload = [
  optionalExcelClient(storeFromQueryOrBody),
  ...[...managerApi, requireStoreFromRequest(storeFromQueryOrBody)].map(unlessExcel)
]

// Logged-in admin, or that store's workbook
const adminOrExcelUpload = [
  optionalExcelClient(storeFromQueryOrBody),
  ...[...adminApi, requireStoreFromRequest(storeFromQueryOrBody)].map(unlessExcel)
]

// Daily task board upload (see DAILY RESPONSIBILITIES above)
app.put('/api/daily-responsibilities', ...adminOrExcelUpload, uploadDailyResponsibilities)

function buildExcelEmployeeRoster(settings) {
  const buildEmployeeIdentifiers =
    settings.buildEmployeeIdentifiers || {}

  const roster = []

  const roleGroups = [
    {
      role: 'manager',
      employees: settings.managers || []
    },
    {
      role: 'associate',
      employees: settings.associates || []
    },
    {
      role: 'cashier',
      employees: settings.cashiers || []
    }
  ]

  for (const group of roleGroups) {
    for (const suppliedName of group.employees) {
      const employeeName = String(
        suppliedName || ''
      ).trim()

      const employeeNumber = String(
        buildEmployeeIdentifiers[
          employeeName
        ] || ''
      ).trim()

      if (
        !employeeName ||
        !employeeNumber
      ) {
        continue
      }

      roster.push({
        employeeNumber,
        employeeName,
        role: group.role
      })
    }
  }

  return roster
}

function validateExcelEmployeeRoster(roster) {
  const seenNumbers = new Map()
  const seenNames = new Map()

  const duplicateNumbers = []
  const duplicateNames = []

  for (const employee of roster) {
    const normalizedNumber =
      employee.employeeNumber.toLowerCase()

    const normalizedName =
      employee.employeeName.toLowerCase()

    if (seenNumbers.has(normalizedNumber)) {
      duplicateNumbers.push(
        employee.employeeNumber
      )
    } else {
      seenNumbers.set(
        normalizedNumber,
        employee.employeeName
      )
    }

    if (seenNames.has(normalizedName)) {
      duplicateNames.push(
        employee.employeeName
      )
    } else {
      seenNames.set(
        normalizedName,
        employee.employeeNumber
      )
    }
  }

  return {
    valid:
      duplicateNumbers.length === 0 &&
      duplicateNames.length === 0,

    duplicateNumbers: [
      ...new Set(duplicateNumbers)
    ],

    duplicateNames: [
      ...new Set(duplicateNames)
    ]
  }
}

function createRosterVersion(
  store,
  roster
) {
  const versionSource = JSON.stringify({
    store,

    employees: roster
      .map(employee => ({
        employeeNumber:
          employee.employeeNumber,

        employeeName:
          employee.employeeName,

        role:
          employee.role
      }))
      .sort((first, second) =>
        first.employeeNumber.localeCompare(
          second.employeeNumber
        )
      )
  })

  return crypto
    .createHash('sha256')
    .update(versionSource)
    .digest('hex')
}

app.get(
  '/api/excel/employee-roster',
  requireExcelClient,
  async (req, res) => {
    try {
      const store =
        req.excelClient.store

      const requestedStore = String(
        req.query.store || ''
      ).trim()

      if (
        requestedStore &&
        requestedStore !== store
      ) {
        return res.status(403).json({
          success: false,
          error:
            'This Excel workbook cannot access ' +
            'the requested store.'
        })
      }

      const settings =
        await ScheduleSettings.findOne({
          store
        }).lean()

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found ' +
            `for ${store}.`
        })
      }

      const employees =
        buildExcelEmployeeRoster(settings)

      const validation =
        validateExcelEmployeeRoster(
          employees
        )

      if (!validation.valid) {
        return res.status(409).json({
          success: false,

          error:
            'The employee roster contains duplicate ' +
            'names or employee numbers.',

          duplicateNumbers:
            validation.duplicateNumbers,

          duplicateNames:
            validation.duplicateNames
        })
      }

      const rosterVersion =
        createRosterVersion(
          store,
          employees
        )

      res.setHeader(
        'Cache-Control',
        'no-store'
      )

      console.log(
        'Excel roster downloaded:',
        {
          clientId:
            req.excelClient.clientId,

          store,

          employeeCount:
            employees.length,

          rosterVersion
        }
      )

      return res.json({
        success: true,
        store,
        generatedAt:
          new Date().toISOString(),
        rosterVersion,
        employeeCount:
          employees.length,
        employees
      })
    } catch (err) {
      console.error(
        'Excel roster download error:',
        err
      )

      return res.status(500).json({
        success: false,
        error:
          'The employee roster could not be downloaded.'
      })
    }
  }
)

app.post(
  '/api/excel/attendance',
  requireExcelClient,
  async (req, res) => {
    try {
      const store =
        req.excelClient.store

      const {
        rosterVersion,
        attendance
      } = req.body

      if (
        !attendance ||
        typeof attendance !== 'object' ||
        Array.isArray(attendance)
      ) {
        return res.status(400).json({
          success: false,
          error:
            'Attendance must be a JSON object.'
        })
      }

      const settings =
        await ScheduleSettings.findOne({
          store
        }).lean()

      if (!settings) {
        return res.status(404).json({
          success: false,
          error:
            'Schedule settings were not found ' +
            `for ${store}.`
        })
      }

      const currentRoster =
        buildExcelEmployeeRoster(settings)

      const rosterValidation =
        validateExcelEmployeeRoster(
          currentRoster
        )

      if (!rosterValidation.valid) {
        return res.status(409).json({
          success: false,
          error:
            'The server employee roster contains ' +
            'duplicate employee information.'
        })
      }

      const currentRosterVersion =
        createRosterVersion(
          store,
          currentRoster
        )

      if (
        rosterVersion &&
        rosterVersion !==
          currentRosterVersion
      ) {
        return res.status(409).json({
          success: false,
          code: 'ROSTER_OUTDATED',
          error:
            'The employee roster has changed. ' +
            'Refresh Sheet3 and try again.',
          currentRosterVersion
        })
      }

      const rosterByNumber =
        new Map(
          currentRoster.map(employee => [
            employee.employeeNumber,
            employee
          ])
        )

      const cleanAttendance = {}
      const rejectedNumbers = []

      for (
        const [
          suppliedNumber,
          suppliedRecord
        ] of Object.entries(attendance)
      ) {
        const record =
          suppliedRecord &&
          typeof suppliedRecord === 'object'
            ? suppliedRecord
            : {}

        const employeeNumber = String(
          record.employeeNumber ||
          suppliedNumber ||
          ''
        ).trim()

        if (!employeeNumber) {
          continue
        }

        const rosterEmployee =
          rosterByNumber.get(
            employeeNumber
          )

        if (!rosterEmployee) {
          rejectedNumbers.push(
            employeeNumber
          )

          continue
        }

        cleanAttendance[employeeNumber] = {
          employeeNumber,

          employeeName:
            rosterEmployee.employeeName,

          week:
            cleanAttendancePeriod(
              record.week
            ),

          year:
            cleanAttendancePeriod(
              record.year
            ),

          allTime:
            cleanAttendancePeriod(
              record.allTime
            )
        }
      }

      if (rejectedNumbers.length > 0) {
        return res.status(400).json({
          success: false,
          error:
            'Attendance contains employee numbers ' +
            'that do not belong to this store.',
          rejectedNumbers: [
            ...new Set(rejectedNumbers)
          ]
        })
      }

      if (
        Object.keys(cleanAttendance).length === 0
      ) {
        return res.status(400).json({
          success: false,
          error:
            'No valid attendance records were supplied.'
        })
      }

      const updatedSettings =
        await ScheduleSettings.findOneAndUpdate(
          {
            store
          },
          {
            $set: {
              attendance:
                cleanAttendance
            }
          },
          {
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true
          }
        ).lean()

      console.log(
        'Excel attendance uploaded:',
        {
          clientId:
            req.excelClient.clientId,

          store,

          employeeCount:
            Object.keys(
              cleanAttendance
            ).length,

          rosterVersion:
            currentRosterVersion
        }
      )

      return res.json({
        success: true,
        store,

        employeeCount:
          Object.keys(
            cleanAttendance
          ).length,

        rosterVersion:
          currentRosterVersion,

        attendance:
          updatedSettings.attendance || {}
      })
    } catch (err) {
      console.error(
        'Excel attendance upload error:',
        err
      )

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Attendance could not be uploaded.'
      })
    }
  }
)

app.get("/my-requests", ...approvedPage, requireRole('vendor', 'manager'), async (req, res) => {
  const { store } = req.query;

  // By account, not name: two people can share a name
  const filter = {
    userId: req.user._id
  };

  const rows = await ItemRequest.find(filter)
    .sort({ created_at: -1 })
    .lean();

  //console.log(rows)
  res.render("my-requests.ejs", {
    user: req.user,
    requests: rows,
    // The stores this person can reserve in, for the filter and map link
    storeOptions: STORE_LIST
      .filter(name => canAccessStore(req.user, name))
      .map(name => ({ mapId: STORE_PAGES[name].mapId, label: name, mapPath: STORE_PAGES[name].mapPath })),
    // Goes into the page's script: only allow a plain map id
    selectedStore: /^[A-Za-z -]{1,40}$/.test(String(req.query.store || ''))
      ? String(req.query.store)
      : ""
  });
});


// ------------------------
// FINAL PAGES (ADMIN ONLY)
// ------------------------


// ------------------------
// WEEKLY HOURS BUDGET
// ------------------------
//
// One budget per store: a default for every week, plus per-week overrides.
// Managers see it on the Schedule page; only admins can change it.

const MAX_BUDGET_HOURS = 10000

function hoursBudgetView(doc) {
  return {
    defaultHours: doc && typeof doc.defaultHours === 'number' ? doc.defaultHours : null,
    overrides: ((doc && doc.overrides) || [])
      .map(entry => ({ weekStart: entry.weekStart, hours: entry.hours }))
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart))
  }
}

// '' or null clears the value; otherwise a number of hours, 2 decimals.
// Returns { hours } or { error }.
function cleanBudgetHours(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return { hours: null }
  }

  const hours = Number(value)

  if (!Number.isFinite(hours) || hours < 0 || hours > MAX_BUDGET_HOURS) {
    return { error: `Enter a number of hours between 0 and ${MAX_BUDGET_HOURS}.` }
  }

  return { hours: Math.round(hours * 100) / 100 }
}

// Body: { store, defaultHours } sets the store default, or
// { store, weekStart, hours } sets one week's override. Empty clears it.
app.put(
  '/api/hours-budget',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const body = req.body || {}
      const settingWeek = Object.prototype.hasOwnProperty.call(body, 'weekStart')

      const cleaned = cleanBudgetHours(settingWeek ? body.hours : body.defaultHours)
      if (cleaned.error) {
        return res.status(400).json({ success: false, error: cleaned.error })
      }

      const weekStart = String(body.weekStart || '')
      if (settingWeek && !isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose a week (it must start on a Monday).' })
      }

      const doc = await HoursBudget.findOne({ store }) || new HoursBudget({ store })

      if (settingWeek) {
        doc.overrides = doc.overrides.filter(entry => entry.weekStart !== weekStart)
        if (cleaned.hours !== null) {
          doc.overrides.push({ weekStart, hours: cleaned.hours })
        }
      } else {
        doc.defaultHours = cleaned.hours
      }

      doc.updatedBy = personRef(req.user)
      await doc.save()

      return res.json({ success: true, budget: hoursBudgetView(doc) })
    } catch (err) {
      console.error('Hours budget save error:', err)
      return res.status(500).json({ success: false, error: 'The hours budget could not be saved.' })
    }
  }
)

// ------------------------
// PTO AND SICK DAYS
// ------------------------
//
// PTO: paid time off hours per employee per schedule week (default 0),
// set in the Build tab next to that week's approved time off. They show in
// the printable schedule's PTO column and count toward total hours and
// the hours budget, but not overtime.
//
// Sick days: an absence on the previous-week review can be marked a paid
// sick day (its hours count as worked) or an unpaid sick day. Either way it
// gets no attendance point recommendation.

// '' / null -> 0; otherwise hours between 0 and max, to 2 decimals.
// Returns { hours } or { error }.
function cleanHoursInput(value, max, label) {
  const text = String(value ?? '').trim()
  if (!text) return { hours: 0 }
  const hours = Number(text)
  if (!Number.isFinite(hours) || hours < 0 || hours > max) {
    return { error: `${label} must be between 0 and ${max}.` }
  }
  return { hours: Math.round(hours * 100) / 100 }
}

const ptoEntryView = entry => ({
  employeeName: entry.employeeName,
  employeeNumber: entry.employeeNumber || '',
  days: Object.fromEntries(SCHEDULE_DAY_KEYS.map(day => [day, (entry.days && entry.days[day]) || 0])),
  hours: entry.hours,
  updatedBy: entry.updatedBy && entry.updatedBy.name,
  updatedAt: entry.updatedAt
})

app.get(
  '/api/pto',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const weekStart = String(req.query.week || '')
      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose the Monday the week starts on.' })
      }
      const entries = await PtoHours.find({ store: req.storeName, weekStart }).lean()
      return res.json({ success: true, weekStart, entries: entries.map(ptoEntryView) })
    } catch (err) {
      console.error('PTO load error:', err)
      return res.status(500).json({ success: false, error: 'PTO hours could not be loaded.' })
    }
  }
)

// Body: { store, weekStart, employeeName, employeeNumber,
//         days: { monday: 8, thursday: 4, ... } }   (paid hours per day;
// all 0 clears). The weekly total is the sum of the days.
app.put(
  '/api/pto',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const body = req.body || {}
      const weekStart = String(body.weekStart || '')
      const employeeName = cleanText(body.employeeName, 100)

      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose the Monday the week starts on.' })
      }
      if (!employeeName) {
        return res.status(400).json({ success: false, error: 'Employee is required.' })
      }

      const suppliedDays = body.days && typeof body.days === 'object' ? body.days : {}
      const days = {}
      for (const day of SCHEDULE_DAY_KEYS) {
        const cleaned = cleanHoursInput(suppliedDays[day], 24, `PTO hours for ${day.charAt(0).toUpperCase() + day.slice(1)}`)
        if (cleaned.error) {
          return res.status(400).json({ success: false, error: cleaned.error })
        }
        days[day] = cleaned.hours
      }
      const hours = Math.round(SCHEDULE_DAY_KEYS.reduce((sum, day) => sum + days[day], 0) * 100) / 100

      if (hours === 0) {
        await PtoHours.deleteOne({ store, weekStart, employeeName })
        return res.json({ success: true, entry: { employeeName, days, hours: 0 } })
      }

      const entry = await PtoHours.findOneAndUpdate(
        { store, weekStart, employeeName },
        {
          $set: {
            days,
            hours,
            employeeNumber: cleanText(body.employeeNumber, 32),
            updatedBy: personRef(req.user)
          },
          $setOnInsert: { store, weekStart, employeeName }
        },
        { upsert: true, returnDocument: 'after' }
      ).lean()

      return res.json({ success: true, entry: ptoEntryView(entry) })
    } catch (err) {
      console.error('PTO save error:', err)
      return res.status(500).json({ success: false, error: 'PTO hours could not be saved.' })
    }
  }
)

const sickDayView = entry => ({
  employeeNumber: entry.employeeNumber,
  employeeName: entry.employeeName || '',
  date: entry.date,
  type: entry.type,
  hours: entry.type === 'paid-sick' ? entry.hours : 0,
  updatedBy: entry.updatedBy && entry.updatedBy.name,
  updatedAt: entry.updatedAt
})

async function sickDaysForWeek(store, weekStart) {
  if (!isMonday(weekStart)) return []
  const entries = await SickDay.find({ store, weekStart }).lean()
  return entries.map(sickDayView)
}

// Body: { store, weekStart, employeeNumber, employeeName, date, type, hours }
// type: 'paid-sick' | 'unpaid-sick' | '' (back to an ordinary absence)
app.put(
  '/api/sick-days',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const body = req.body || {}
      const weekStart = String(body.weekStart || '')
      const date = String(body.date || '')
      const employeeNumber = cleanText(body.employeeNumber, 32)
      const type = String(body.type || '')

      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'The reviewed week is missing.' })
      }
      if (!parseYmd(date) || date < weekStart || date > addDaysYmd(weekStart, 6)) {
        return res.status(400).json({ success: false, error: 'The day must be in the reviewed week.' })
      }
      if (!employeeNumber) {
        return res.status(400).json({ success: false, error: 'This employee has no employee number on the schedule.' })
      }
      if (type && !['paid-sick', 'unpaid-sick'].includes(type)) {
        return res.status(400).json({ success: false, error: 'Choose paid sick day or unpaid sick day.' })
      }

      if (!type) {
        await SickDay.deleteOne({ store, employeeNumber, date })
        await refreshWeekHours(store, weekStart)
        return res.json({ success: true, sickDay: null })
      }

      let hours = 0
      if (type === 'paid-sick') {
        const cleaned = cleanHoursInput(body.hours, 24, 'Sick hours')
        if (cleaned.error) {
          return res.status(400).json({ success: false, error: cleaned.error })
        }
        if (cleaned.hours <= 0) {
          return res.status(400).json({ success: false, error: 'Enter the paid sick hours for that day.' })
        }
        hours = cleaned.hours
      }

      const entry = await SickDay.findOneAndUpdate(
        { store, employeeNumber, date },
        {
          $set: {
            weekStart,
            type,
            hours,
            employeeName: cleanText(body.employeeName, 100),
            updatedBy: personRef(req.user)
          },
          $setOnInsert: { store, employeeNumber, date }
        },
        { upsert: true, returnDocument: 'after' }
      ).lean()

      // Paid sick hours count as worked on the Scheduling Review
      await refreshWeekHours(store, weekStart)

      return res.json({ success: true, sickDay: sickDayView(entry) })
    } catch (err) {
      console.error('Sick day save error:', err)
      return res.status(500).json({ success: false, error: 'The sick day could not be saved.' })
    }
  }
)

// ------------------------
// PREVIOUS WEEK REVIEW HISTORY
// ------------------------
//
// Uploads still update ScheduleSettings (the latest week, what the page opens
// with); a copy of each week is also kept in PreviousWeekReview so earlier
// weeks can be opened again from the Previous Week tab. Only a rolling 4 weeks
// are kept: older weeks are deleted on each upload and at startup.

const WEEK_HISTORY_WEEKS = 4

// Monday of the oldest week still kept (4 weeks before this week)
const oldestKeptWeek = () =>
  addDaysYmd(mondayOf(storeToday()), -7 * WEEK_HISTORY_WEEKS)

async function pruneWeekHistory() {
  const { deletedCount } = await PreviousWeekReview.deleteMany({
    weekStart: { $lt: oldestKeptWeek() }
  })
  if (deletedCount) console.log(`Deleted ${deletedCount} previous week review(s) older than ${WEEK_HISTORY_WEEKS} weeks`)
}

const PREVIOUS_WEEK_FIELDS = [
  'employeeIdentifiers', 'previousScheduledShifts', 'previousActualShifts',
  'previousActualHours', 'previousScheduledHours'
]

const previousWeekMonday = date =>
  date ? mondayOf(new Date(date).toISOString().slice(0, 10)) : ''

// Copies the store's current previous-week data into the history
async function saveWeekHistory(store, uploadedBy) {
  const settings = await ScheduleSettings.findOne({ store }).lean()
  const weekStart = settings && previousWeekMonday(settings.previousWeekStart)
  await pruneWeekHistory()
  if (!isMonday(weekStart) || weekStart < oldestKeptWeek()) return

  await PreviousWeekReview.findOneAndUpdate(
    { store, weekStart },
    {
      $set: {
        previousWeekStart: settings.previousWeekStart,
        previousWeekEnd: settings.previousWeekEnd || null,
        ...Object.fromEntries(PREVIOUS_WEEK_FIELDS.map(field => [field, settings[field] || {}])),
        ...(uploadedBy ? { uploadedBy } : {})
      },
      $setOnInsert: { store, weekStart }
    },
    { upsert: true }
  )

  // The Scheduling Review keeps this week's totals for good. A failure
  // there shouldn't fail the upload.
  await recordWeekHours(store, weekStart)
    .catch(err => console.error(`[weekly-hours] ${store} ${weekStart} could not be recorded:`, err))
}

const uploaderOf = (req, store) =>
  req.user ? personRef(req.user) : { name: `${store} workbook` }

// One-time, repeatable: each store's current week goes into the history
async function backfillWeekHistory() {
  await pruneWeekHistory()
  const stores = await ScheduleSettings.find({ previousWeekStart: { $ne: null } }).select('store').lean()
  for (const { store } of stores) {
    const settings = await ScheduleSettings.findOne({ store }).select('previousWeekStart').lean()
    const weekStart = previousWeekMonday(settings.previousWeekStart)
    if (isMonday(weekStart) && !(await PreviousWeekReview.exists({ store, weekStart }))) {
      await saveWeekHistory(store, null)
      console.log(`Saved ${store}'s previous week (${weekStart}) to the history`)
    }
  }
}

// ------------------------
// SCHEDULING REVIEW: WEEKLY HOURS TOTALS
// ------------------------
//
// Each reviewed week's hours, per person and per store, kept for good in
// WeeklyHours (the 4-week PreviousWeekReview history is pruned). People with
// an employee ID: scheduled and worked as on the Previous Week review
// (worked includes paid sick hours). People without one can't punch in, so
// their hours on the week's approved schedule count as scheduled and worked.
// A week is recorded when its previous-week data is uploaded, and again when
// its sick days or approved schedule change while its upload is still kept.

const round2 = value => Math.round(Number(value || 0) * 100) / 100

const SEASONS = [
  { id: 'winter', label: 'Winter', months: [12, 1, 2] },
  { id: 'spring', label: 'Spring', months: [3, 4, 5] },
  { id: 'summer', label: 'Summer', months: [6, 7, 8] },
  { id: 'fall', label: 'Fall', months: [9, 10, 11] }
]

// Month, season and year a week counts toward: those of its Thursday
function weekPeriods(weekStart) {
  const thursday = addDaysYmd(weekStart, 3)
  const year = Number(thursday.slice(0, 4))
  const month = Number(thursday.slice(5, 7))
  const season = SEASONS.find(entry => entry.months.includes(month))
  // January and February belong to the winter that began the December before
  const seasonYear = season.id === 'winter' && month <= 2 ? year - 1 : year
  return { month: thursday.slice(0, 7), season: `${seasonYear}-${season.id}`, year: String(year) }
}

// No employee ID (or a placeholder like TEMP1): Paychex can't have punches
const hasPaychexId = number => /^\d+$/.test(String(number || '').trim())

// The first week recorded (Monday); earlier weeks are never recorded
const WEEKLY_HOURS_FIRST_WEEK = '2026-11-16'

async function recordWeekHours(store, weekStart) {
  if (!isMonday(weekStart) || weekStart < WEEKLY_HOURS_FIRST_WEEK) return null

  const history = await PreviousWeekReview.findOne({ store, weekStart }).lean()
  if (!history) return null

  const [settings, existing, posted, sickDays, salariedLinks, budget] = await Promise.all([
    ScheduleSettings.findOne({ store }).select('managers associates cashiers buildEmployeeIdentifiers').lean(),
    WeeklyHours.findOne({ store, weekStart }).lean(),
    PostedSchedule.findOne({ store, weekStart, 'approved.approvedAt': { $exists: true } })
      .select('approved.snapshot.groups').lean(),
    sickDaysForWeek(store, weekStart),
    PaychexEmployeeLink.find({ store, salaried: true }).select('employeeNumber').lean(),
    HoursBudget.findOne({ store }).lean()
  ])

  // Everyone on the Build tab now, plus anyone recorded for this week
  // before (so recording again after someone leaves keeps their hours)
  const hasCashiers = Boolean(SCHEDULE_STORES[store] && SCHEDULE_STORES[store].hasCashiers)
  const earlier = ((existing && existing.employees) || []).filter(employee => employee.canPunch)
  const current = settings || {}
  const report = buildPreviousWeekReport({
    settings: {
      previousWeekStart: history.previousWeekStart,
      previousWeekEnd: history.previousWeekEnd,
      managers: [
        ...(current.managers || []),
        ...(current.associates || []),
        ...(hasCashiers ? (current.cashiers || []) : []),
        ...earlier.map(employee => employee.name)
      ],
      associates: [],
      cashiers: [],
      buildEmployeeIdentifiers: {
        ...Object.fromEntries(earlier.map(employee => [employee.name, employee.employeeNumber])),
        ...(current.buildEmployeeIdentifiers || {})
      },
      ...Object.fromEntries(PREVIOUS_WEEK_FIELDS.map(field => [field, history[field] || {}]))
    },
    hasCashiers: false,
    sickDays,
    salariedNumbers: new Set(salariedLinks.map(link => link.employeeNumber)),
    hoursBudget: hoursBudgetView(budget)
  })
  if (report.weekStart !== weekStart) return null

  const employees = report.rows.map(row => ({
    key: row.employeeNumber,
    name: row.fullName,
    employeeNumber: row.employeeNumber,
    canPunch: true,
    scheduled: round2(row.scheduledTotal),
    worked: round2(row.workedTotal)
  }))

  // People without an ID: their approved-schedule hours, merged across groups
  const reviewedNames = new Set(employees.map(employee => employee.name.trim().toLowerCase()))
  const noId = new Map()
  for (const group of (posted && posted.approved && posted.approved.snapshot && posted.approved.snapshot.groups) || []) {
    for (const person of group.employees || []) {
      const number = String(person.employeeNumber || '').trim()
      const name = String(person.name || '').trim()
      if (!name || hasPaychexId(number) || reviewedNames.has(name.toLowerCase())) continue
      const key = number || `name:${name.toLowerCase()}`
      const hours = SCHEDULE_DAY_KEYS.reduce((sum, day) => sum + snapshotDayHours(person, day), 0)
      const entry = noId.get(key) || { key, name, employeeNumber: number, canPunch: false, scheduled: 0, worked: 0 }
      entry.scheduled += hours
      entry.worked += hours
      noId.set(key, entry)
    }
  }
  for (const entry of noId.values()) {
    if (entry.scheduled <= 0) continue
    employees.push({ ...entry, scheduled: round2(entry.scheduled), worked: round2(entry.worked) })
  }

  const sum = (list, field) => round2(list.reduce((total, employee) => total + employee[field], 0))
  const noIdHours = sum(employees.filter(employee => !employee.canPunch), 'worked')

  await WeeklyHours.updateOne(
    { store, weekStart },
    {
      $set: {
        ...weekPeriods(weekStart),
        employees,
        totals: { scheduled: sum(employees, 'scheduled'), worked: sum(employees, 'worked'), noIdHours },
        budgetHours: typeof report.totals.budgetHours === 'number' ? report.totals.budgetHours : null,
        hasApprovedSchedule: Boolean(posted)
      },
      $setOnInsert: { store, weekStart }
    },
    { upsert: true }
  )
  return true
}

// After a change that affects a recorded week (sick days, an approval)
function refreshWeekHours(store, weekStart) {
  return recordWeekHours(store, weekStart)
    .catch(err => console.error(`[weekly-hours] ${store} ${weekStart} could not be refreshed:`, err))
}

// Startup: any kept week (from the first week on) that hasn't been recorded,
// in case recording failed during an upload
async function backfillWeeklyHours() {
  const kept = await PreviousWeekReview.find({ weekStart: { $gte: WEEKLY_HOURS_FIRST_WEEK } })
    .select('store weekStart').lean()
  for (const { store, weekStart } of kept) {
    if (!(await WeeklyHours.exists({ store, weekStart }))) {
      if (await recordWeekHours(store, weekStart)) {
        console.log(`[weekly-hours] Recorded ${store} ${weekStart}`)
      }
    }
  }
}

// Weeks with a saved review, newest first
app.get(
  '/api/previous-week-reviews',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const weeks = await PreviousWeekReview.find({ store: req.storeName, weekStart: { $gte: oldestKeptWeek() } })
        .select('weekStart updatedAt uploadedBy')
        .sort({ weekStart: -1 })
        .lean()

      return res.json({
        success: true,
        weeks: weeks.map(week => ({
          weekStart: week.weekStart,
          range: weekRangeText(week.weekStart),
          uploadedAt: week.updatedAt,
          uploadedBy: week.uploadedBy && week.uploadedBy.name
        }))
      })
    } catch (err) {
      console.error('Previous week list error:', err)
      return res.status(500).json({ success: false, error: 'Earlier weeks could not be loaded.' })
    }
  }
)

// One saved week's review data, plus its sick days
app.get(
  '/api/previous-week-reviews/:week',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const weekStart = String(req.params.week || '')
      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose a week (it must start on a Monday).' })
      }

      const review = weekStart >= oldestKeptWeek()
        ? await PreviousWeekReview.findOne({ store: req.storeName, weekStart }).lean()
        : null
      if (!review) {
        return res.status(404).json({ success: false, error: `No review is saved for that week (only the last ${WEEK_HISTORY_WEEKS} weeks are kept).` })
      }

      return res.json({
        success: true,
        weekStart,
        previousWeekStart: review.previousWeekStart,
        previousWeekEnd: review.previousWeekEnd,
        ...Object.fromEntries(PREVIOUS_WEEK_FIELDS.map(field => [field, review[field] || {}])),
        sickDays: await sickDaysForWeek(req.storeName, weekStart)
      })
    } catch (err) {
      console.error('Previous week load error:', err)
      return res.status(500).json({ success: false, error: 'That week could not be loaded.' })
    }
  }
)

// ------------------------
// PREVIOUS WEEK REVIEW: "READY FOR ADMIN REVIEW" EMAIL
// ------------------------
//
// A manager (or admin) presses "Ping admin" at the bottom of the Previous
// Week tab; Brevo emails the reviewer that the store's review is ready.
// Limited to once per 15 minutes per store to protect the daily email limit.

const PREVIOUS_WEEK_PING_INTERVAL_MS = 15 * 60 * 1000

function previousWeekReviewRecipients() {
  return String(process.env.PREVIOUS_WEEK_REVIEW_NOTIFY_TO || 'sclark@delaneyliquors.com')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)
}

const previousWeekPingView = ping => ping && ping.sentAt
  ? { sentAt: ping.sentAt, weekStart: ping.weekStart || '', sentBy: ping.sentBy && ping.sentBy.name }
  : null

app.post(
  '/api/previous-week-review/ping',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    const store = req.storeName
    try {
      const settings = await ScheduleSettings.findOne({ store })
        .select('previousWeekStart previousWeekEnd previousWeekReviewPing')
        .lean()

      if (!settings || !settings.previousWeekStart) {
        return res.status(400).json({ success: false, error: 'No previous week has been uploaded for this store yet.' })
      }

      const weekStart = mondayOf(new Date(settings.previousWeekStart).toISOString().slice(0, 10))
      const now = new Date()

      // Claim the send atomically so a double click can't send twice
      const claimed = await ScheduleSettings.findOneAndUpdate(
        {
          store,
          $or: [
            { 'previousWeekReviewPing.sentAt': { $exists: false } },
            { 'previousWeekReviewPing.sentAt': null },
            { 'previousWeekReviewPing.sentAt': { $lte: new Date(now.getTime() - PREVIOUS_WEEK_PING_INTERVAL_MS) } }
          ]
        },
        { $set: { previousWeekReviewPing: { sentAt: now, weekStart, sentBy: personRef(req.user) } } },
        { returnDocument: 'before' }
      ).lean()

      if (!claimed) {
        const last = settings.previousWeekReviewPing
        const waitMinutes = Math.max(1, Math.ceil(
          (new Date(last.sentAt).getTime() + PREVIOUS_WEEK_PING_INTERVAL_MS - now.getTime()) / 60000
        ))
        return res.status(429).json({
          success: false,
          error: `The admin was already pinged${last.sentBy && last.sentBy.name ? ` by ${last.sentBy.name}` : ''}. You can ping again in ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'}.`,
          lastPing: previousWeekPingView(last)
        })
      }

      const range = weekRangeText(weekStart)
      const link = `${getAppBaseUrl()}${STORE_PAGES[store].schedulePath}`
      const summary = `The previous week review for ${store} (week of ${range}) is ready for admin review.`

      try {
        await sendEmail({
          to: previousWeekReviewRecipients(),
          subject: `${store}: previous week review ready for admin review`,
          text:
            `${summary}\n\n` +
            `Sent by ${req.user.name}.\n\n` +
            `Open the ${store} schedule and go to the "Previous Week" tab: ${link}`,
          html:
            `<p>${escapeHtml(summary)}</p>` +
            `<p>Sent by ${escapeHtml(req.user.name)}.</p>` +
            `<p><a href="${escapeHtml(link)}">Open the ${escapeHtml(store)} schedule</a> and go to the "Previous Week" tab.</p>`
        })
      } catch (err) {
        // Not sent: give the claim back so they can try again right away
        await ScheduleSettings.updateOne(
          { store },
          claimed.previousWeekReviewPing && claimed.previousWeekReviewPing.sentAt
            ? { $set: { previousWeekReviewPing: claimed.previousWeekReviewPing } }
            : { $unset: { previousWeekReviewPing: 1 } }
        )
        console.error('Previous week review email failed:', err)
        return res.status(502).json({ success: false, error: 'The email could not be sent. Please try again in a moment.' })
      }

      return res.json({
        success: true,
        lastPing: { sentAt: now, weekStart, sentBy: req.user.name }
      })
    } catch (err) {
      console.error(`${store} previous week ping error:`, err)
      return res.status(500).json({ success: false, error: 'The email could not be sent.' })
    }
  }
)

// Schedule page for every store: one shared view, with each store's preset
// coverage rows and whether it schedules cashiers from config/scheduleStores.js
for (const store of STORE_LIST) {
  const setup = SCHEDULE_STORES[store]

  app.get(
    STORE_PAGES[store].schedulePath,
    ...managerPage(store),
    async (req, res) => {
      try {
        let settings =
          await ScheduleSettings.findOne({ store }).lean()

        if (!settings) {
          const createdSettings =
            await ScheduleSettings.create({
              store,
              managers: [],
              associates: [],
              cashiers: [],
              availability: {},
              assignments: {},
              attendance: {},
              employeeIdentifiers: {},
              buildEmployeeIdentifiers: {},
              previousScheduledShifts: {},
              previousActualShifts: {},
              previousActualHours: {},
              previousScheduledHours: {},
              previousWeekStart: null,
              previousWeekEnd: null
            })

          settings = createdSettings.toObject()
        }

        const hoursBudget = hoursBudgetView(
          await HoursBudget.findOne({ store }).lean()
        )

        // Sick days already marked for the uploaded previous week
        const previousMonday = settings.previousWeekStart
          ? mondayOf(new Date(settings.previousWeekStart).toISOString().slice(0, 10))
          : ''
        const sickDays = previousMonday ? await sickDaysForWeek(store, previousMonday) : []

        // Employee numbers marked salaried (no paid OT) or keyholder on the
        // Paychex IDs page
        const flaggedLinks = await PaychexEmployeeLink.find({
          store,
          $or: [{ salaried: true }, { keyholder: true }]
        })
          .select('employeeNumber salaried keyholder')
          .lean()
        const salariedEmployeeNumbers = flaggedLinks
          .filter(link => link.salaried)
          .map(link => link.employeeNumber)
        const keyholderEmployeeNumbers = flaggedLinks
          .filter(link => link.keyholder)
          .map(link => link.employeeNumber)

        // Opening and closing times, for marking the keyholder openers/closers
        const storeHours = storeHoursView(await StoreHours.findOne({ store }).lean())

        return res.render('Store Schedule.ejs', {
          user: req.user,
          // The manager's own view of this store's approved schedule
          myScheduleUrl: STORE_PAGES[store].employeePath,
          pendingTimeOffCount: await pendingTimeOffCount(req.user),
          mapId: store,
          storeName: store,
          scheduleSetup: setup,
          scheduleData: {
            store,
            managers: settings.managers || [],
            associates: settings.associates || [],
            // Cashiers only exist at stores that schedule them
            cashiers: setup.hasCashiers ? (settings.cashiers || []) : [],
            approvedOvertimeHours: settings.approvedOvertimeHours || {},
            availability: settings.availability || {},
            assignments: settings.assignments || {},
            attendance: settings.attendance || {},
            buildEmployeeIdentifiers: settings.buildEmployeeIdentifiers || {},
            employeeIdentifiers: settings.employeeIdentifiers || {},
            previousScheduledShifts: settings.previousScheduledShifts || {},
            previousActualShifts: settings.previousActualShifts || {},
            previousActualHours: settings.previousActualHours || {},
            previousScheduledHours: settings.previousScheduledHours || {},
            previousWeekStart: settings.previousWeekStart || null,
            previousWeekEnd: settings.previousWeekEnd || null,
            hoursBudget,
            sickDays,
            salariedEmployeeNumbers,
            keyholderEmployeeNumbers,
            storeHours,
            previousWeekReviewPing:previousWeekPingView(settings.previousWeekReviewPing)
          }
        })
      } catch (err) {
        console.error(`${store} schedule page error:`, err)
        return res.status(500).send(`Error loading ${store} schedule`)
      }
    }
  )
}





// ------------------------
// ADMIN USER MGMT
// ------------------------

app.get('/admin/users', ...adminPage, async (req, res) => {
  const users = await User.find()
    .select('name email role stores accessStatus accessRequest emailVerified rosterLinks')
    .sort({ name: 1 })
    .lean()

  const rosters = await getRosters(STORE_LIST)
  const owners = await getLinkOwners()

  res.render('admin-users.ejs', {
    user: req.user,
    users: users.map(u => ({
      ...u,
      linkDescriptions: describeRosterLinks(u, rosters),
      linkSuggestions: suggestionsFor(u, STORE_LIST, rosters, owners)
    })),
    rosters: rostersForForm(rosters, owners),
    roles: ACCESS_ROLES,
    roleLabels: ROLE_LABELS,
    storeList: STORE_LIST,
    formatStores,
    message: req.query.message || '',
    error: req.query.error || ''
  })
})

function redirectWithMessage(res, path, { message, error }) {
  const params = new URLSearchParams()
  if (message) params.set('message', message)
  if (error) params.set('error', error)
  return res.redirect(`${path}?${params.toString()}`)
}

// Set a user's role and stores directly (also approves them)
app.post('/admin/users/:id/access', ...adminPage, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return redirectWithMessage(res, '/admin/users', { error: 'User not found.' })
    }

    const target = await User.findById(req.params.id)

    if (!target) {
      return redirectWithMessage(res, '/admin/users', { error: 'User not found.' })
    }

    if (target._id.equals(req.user._id)) {
      return redirectWithMessage(res, '/admin/users', {
        error: 'You cannot change your own access.'
      })
    }

    if (!target.emailVerified) {
      return redirectWithMessage(res, '/admin/users', {
        error: `${target.email} has not verified their email yet.`
      })
    }

    const role = String(req.body.role || '')
    const stores = normalizeStoreList(req.body.stores)

    if (!ACCESS_ROLES.includes(role)) {
      return redirectWithMessage(res, '/admin/users', { error: 'Choose a valid role.' })
    }

    if (role !== 'admin' && !stores.length) {
      return redirectWithMessage(res, '/admin/users', {
        error: 'Choose at least one store.'
      })
    }

    const grantedStores = role === 'admin' ? [ALL_STORES_VALUE] : stores

    const linkResult = await readRosterLinks(req.body, {
      role,
      stores: grantedStores,
      targetUserId: target._id
    })

    if (linkResult.error) {
      return redirectWithMessage(res, '/admin/users', { error: linkResult.error })
    }

    target.role = role
    target.stores = grantedStores
    target.rosterLinks = linkResult.links
    target.accessStatus = 'approved'
    target.accessReview = {
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
      decision: 'approved'
    }
    await target.save()

    return redirectWithMessage(res, '/admin/users', {
      message: `${target.email} is now ${ROLE_LABELS[role]} for ${formatStores(target.stores)}.`
    })
  } catch (err) {
    console.error('Set user access error:', err)
    return redirectWithMessage(res, '/admin/users', { error: 'Could not update the user.' })
  }
})

// Remove all access; the user can request again
app.post('/admin/users/:id/revoke', ...adminPage, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return redirectWithMessage(res, '/admin/users', { error: 'User not found.' })
    }

    const target = await User.findById(req.params.id)

    if (!target) {
      return redirectWithMessage(res, '/admin/users', { error: 'User not found.' })
    }

    if (target._id.equals(req.user._id)) {
      return redirectWithMessage(res, '/admin/users', {
        error: 'You cannot revoke your own access.'
      })
    }

    target.role = 'none'
    target.stores = []
    target.accessStatus = 'none'
    // Fresh start: clears the 6-hour request cooldown too
    target.accessRequest = undefined
    // Free their roster entries for another account
    target.rosterLinks = []
    target.accessReview = {
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
      decision: 'revoked'
    }
    await target.save()

    return redirectWithMessage(res, '/admin/users', {
      message: `Access revoked for ${target.email}.`
    })
  } catch (err) {
    console.error('Revoke user access error:', err)
    return redirectWithMessage(res, '/admin/users', { error: 'Could not revoke access.' })
  }
})

// ------------------------
// ROSTER LINKS
// ------------------------
//
// An employee or manager account is linked to the person it belongs to on
// each store's schedule roster, by employee number. Approvers pick the
// entry when approving (a name match is suggested); admins can change it
// on the Admin Panel. Employees must be linked to be approved.

const LINKED_ROLES = ['employee', 'manager']

// Everyone on a store's roster who has an employee number (only they can
// be linked), with their roster role
async function getStoreRoster(store) {
  const settings = await ScheduleSettings.findOne({ store }).lean()
  if (!settings) return []

  const ids = settings.buildEmployeeIdentifiers || {}
  const setup = SCHEDULE_STORES[store]
  const groups = [
    ['Manager', settings.managers],
    ['Associate', settings.associates],
    ...(setup && setup.hasCashiers ? [['Cashier', settings.cashiers]] : [])
  ]

  const seen = new Set()
  const roster = []

  for (const [role, names] of groups) {
    for (const name of names || []) {
      const employeeNumber = String(ids[name] || '').trim()
      if (!employeeNumber || seen.has(employeeNumber)) continue
      seen.add(employeeNumber)
      roster.push({ name, employeeNumber, role })
    }
  }

  return roster.sort((a, b) => a.name.localeCompare(b.name))
}

async function getRosters(stores) {
  const rosters = {}
  for (const store of stores) {
    rosters[store] = await getStoreRoster(store)
  }
  return rosters
}

// ------------------------
// PAYCHEX IDS
// ------------------------
//
// Each employee's Paychex Flex Time User ID and labor level 1 (LL1), per
// store, matched to the roster by employee number. Used to send approved
// schedules into Paychex's scheduler.

const PAYCHEX_LINK_SOURCES = ['page', 'paste', 'excel', 'extension']
const MAX_PAYCHEX_LINKS_PER_SAVE = 500

function paychexLinkView(link) {
  return {
    employeeNumber: link.employeeNumber,
    employeeName: link.employeeName || '',
    paychexUserId: typeof link.paychexUserId === 'number' ? link.paychexUserId : null,
    ll1: typeof link.ll1 === 'number' ? link.ll1 : null,
    salaried: link.salaried === true,
    keyholder: link.keyholder === true,
    source: link.source,
    updatedBy: link.updatedBy && link.updatedBy.name,
    updatedAt: link.updatedAt
  }
}

// '' / null -> null; otherwise a whole number >= min. Returns { value } or { error }.
function cleanWholeNumber(value, min, label, required) {
  const text = String(value ?? '').trim()
  if (!text) {
    return required ? { error: `${label} is required.` } : { value: null }
  }
  if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > 2147483647) {
    return { error: `${label} must be a whole number${min ? ` of at least ${min}` : ''}.` }
  }
  return { value: Number(text) }
}

// "yes", "y", "true", "1", "salaried", "x" -> true; blank -> undefined (leave as is)
function cleanSalaried(value) {
  if (value === true || value === false) return value
  const text = String(value ?? '').trim().toLowerCase()
  if (!text) return undefined
  if (['yes', 'y', 'true', '1', 'salaried', 'salary', 'x'].includes(text)) return true
  if (['no', 'n', 'false', '0', 'hourly'].includes(text)) return false
  return null
}

// Same as cleanSalaried, for the keyholder column
function cleanKeyholder(value) {
  if (value === true || value === false) return value
  const text = String(value ?? '').trim().toLowerCase()
  if (!text) return undefined
  if (['yes', 'y', 'true', '1', 'keyholder', 'key', 'x'].includes(text)) return true
  if (['no', 'n', 'false', '0'].includes(text)) return false
  return null
}

// One incoming row -> { link } or { error }
function cleanPaychexLink(row) {
  const employeeNumber = String((row && row.employeeNumber) ?? '').trim()
  if (!employeeNumber) return { error: 'Employee number is required.' }
  if (employeeNumber.length > 32) return { error: 'Employee number is too long.' }

  const userId = cleanWholeNumber(row.paychexUserId, 1, 'Paychex User ID', false)
  if (userId.error) return { error: userId.error }

  const ll1 = cleanWholeNumber(row.ll1, 0, 'LL1', false)
  if (ll1.error) return { error: ll1.error }

  const salaried = cleanSalaried(row.salaried)
  if (salaried === null) return { error: 'Salaried must be yes or no.' }

  const keyholder = cleanKeyholder(row.keyholder)
  if (keyholder === null) return { error: 'Keyholder must be yes or no.' }

  return {
    link: {
      employeeNumber,
      employeeName: cleanText(row.employeeName, 120),
      paychexUserId: userId.value,
      ll1: ll1.value,
      ...(salaried === undefined ? {} : { salaried }),
      ...(keyholder === undefined ? {} : { keyholder })
    }
  }
}

app.get(
  '/api/paychex-links',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const links = await PaychexEmployeeLink.find({ store: req.storeName })
        .sort({ employeeNumber: 1 })
        .lean()
      return res.json({ success: true, store: req.storeName, links: links.map(paychexLinkView) })
    } catch (err) {
      console.error('Paychex IDs load error:', err)
      return res.status(500).json({ success: false, error: 'Paychex IDs could not be loaded.' })
    }
  }
)

// Body: { store, source?, links: [{ employeeNumber, paychexUserId, ll1, employeeName }] }
// Adds or updates each row (matched by store + employee number). Valid rows
// are saved even if others have errors; the errors are returned by row.
app.put(
  '/api/paychex-links',
  ...adminOrExcelUpload,
  async (req, res) => {
    try {
      const store = req.storeName
      const rows = Array.isArray(req.body && req.body.links) ? req.body.links : null

      if (!rows || !rows.length) {
        return res.status(400).json({ success: false, error: 'Send at least one employee in "links".' })
      }
      if (rows.length > MAX_PAYCHEX_LINKS_PER_SAVE) {
        return res.status(400).json({ success: false, error: `Send at most ${MAX_PAYCHEX_LINKS_PER_SAVE} employees at a time.` })
      }

      const source = req.excelClient
        ? 'excel'
        : (PAYCHEX_LINK_SOURCES.includes(req.body.source) ? req.body.source : 'page')
      const updatedBy = req.user
        ? personRef(req.user)
        : { name: `${store} workbook` }

      const errors = []
      const seen = new Set()
      const operations = []

      rows.forEach((row, index) => {
        const cleaned = cleanPaychexLink(row)
        if (cleaned.error) {
          errors.push({ row: index + 1, employeeNumber: row && row.employeeNumber, error: cleaned.error })
          return
        }
        if (seen.has(cleaned.link.employeeNumber)) {
          errors.push({ row: index + 1, employeeNumber: cleaned.link.employeeNumber, error: 'This employee number appears more than once.' })
          return
        }
        seen.add(cleaned.link.employeeNumber)

        const { employeeName, ...ids } = cleaned.link

        // Nothing left to keep (no IDs, not salaried, not a keyholder): remove the record
        if (ids.paychexUserId === null && ids.ll1 === null && ids.salaried === false && ids.keyholder === false) {
          operations.push({ deleteOne: { filter: { store, employeeNumber: ids.employeeNumber } } })
          return
        }

        operations.push({
          updateOne: {
            filter: { store, employeeNumber: ids.employeeNumber },
            update: {
              $set: {
                ...ids,
                ...(employeeName ? { employeeName } : {}),
                source,
                updatedBy
              },
              $setOnInsert: { store }
            },
            upsert: true
          }
        })
      })

      if (operations.length) {
        await PaychexEmployeeLink.bulkWrite(operations, { ordered: false })
      }

      return res.status(errors.length && !operations.length ? 400 : 200).json({
        success: operations.length > 0,
        saved: operations.length,
        errors
      })
    } catch (err) {
      console.error('Paychex IDs save error:', err)
      return res.status(500).json({ success: false, error: 'Paychex IDs could not be saved.' })
    }
  }
)

app.delete(
  '/api/paychex-links',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const employeeNumber = String((req.body && req.body.employeeNumber) || '').trim()
      if (!employeeNumber) {
        return res.status(400).json({ success: false, error: 'Employee number is required.' })
      }
      const result = await PaychexEmployeeLink.deleteOne({ store: req.storeName, employeeNumber })
      return res.json({ success: true, deleted: result.deletedCount })
    } catch (err) {
      console.error('Paychex IDs delete error:', err)
      return res.status(500).json({ success: false, error: 'The Paychex IDs could not be removed.' })
    }
  }
)

// Roster employees with their Paychex IDs, plus saved IDs whose employee
// number isn't on the roster (left the store, or a typo)
app.get('/paychex-ids', ...adminPage, async (req, res) => {
  try {
    const store = getCanonicalStoreName(req.query.store) || STORE_LIST[0]
    const [roster, links] = await Promise.all([
      getStoreRoster(store),
      PaychexEmployeeLink.find({ store }).lean()
    ])

    const byNumber = new Map(links.map(link => [link.employeeNumber, paychexLinkView(link)]))
    const rows = roster.map(person => ({
      ...person,
      onRoster: true,
      link: byNumber.get(person.employeeNumber) || null
    }))
    const rosterNumbers = new Set(roster.map(person => person.employeeNumber))
    links
      .filter(link => !rosterNumbers.has(link.employeeNumber))
      .forEach(link => rows.push({
        name: link.employeeName || '(not on roster)',
        employeeNumber: link.employeeNumber,
        role: '',
        onRoster: false,
        link: paychexLinkView(link)
      }))

    return res.render('paychex-ids.ejs', {
      user: req.user,
      appBaseUrl: String(process.env.APP_BASE_URL || '').replace(/\/+$/, ''),
      stores: STORE_LIST,
      store,
      rows,
      linkedCount: rows.filter(row => row.onRoster && row.link && row.link.paychexUserId).length,
      salariedCount: rows.filter(row => row.onRoster && row.link && row.link.salaried).length,
      keyholderCount: rows.filter(row => row.onRoster && row.link && row.link.keyholder).length,
      rosterCount: roster.length
    })
  } catch (err) {
    console.error('Paychex IDs page error:', err)
    return res.status(500).send('Error loading Paychex IDs')
  }
})

// ------------------------
// STORE HOURS
// ------------------------

const STORE_HOURS_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const HOURS_TIME = /^([01]\d|2[0-3]):[0-5]\d$/

// { monday: { closed, open: 'HH:MM', close: 'HH:MM' }, ... } with every day
function storeHoursView(doc) {
  const days = (doc && doc.days) || {}
  return Object.fromEntries(STORE_HOURS_DAYS.map(day => {
    const hours = days[day] || {}
    return [day, {
      closed: hours.closed === true,
      open: hours.open || '',
      close: hours.close || ''
    }]
  }))
}

// Incoming days -> { days } or { error }. A day is closed, or has both times
// (closing after opening), or is left blank (not set).
function cleanStoreHours(input) {
  if (!input || typeof input !== 'object') return { error: 'Send the hours for each day.' }

  const days = {}

  for (const day of STORE_HOURS_DAYS) {
    const row = input[day] || {}
    const label = day[0].toUpperCase() + day.slice(1)
    const closed = row.closed === true
    const open = String(row.open || '').trim()
    const close = String(row.close || '').trim()

    if (closed) {
      days[day] = { closed: true, open: '', close: '' }
      continue
    }
    if (!open && !close) {
      days[day] = { closed: false, open: '', close: '' }
      continue
    }
    if (!HOURS_TIME.test(open) || !HOURS_TIME.test(close)) {
      return { error: `${label}: enter both an opening and a closing time, or mark it closed.` }
    }
    if (close <= open) {
      return { error: `${label}: the closing time must be after the opening time.` }
    }
    days[day] = { closed: false, open, close }
  }

  return { days }
}

app.get('/store-hours', ...adminPage, async (req, res) => {
  try {
    const store = getCanonicalStoreName(req.query.store) || STORE_LIST[0]
    const doc = await StoreHours.findOne({ store }).lean()

    return res.render('store-hours.ejs', {
      user: req.user,
      stores: STORE_LIST,
      store,
      days: storeHoursView(doc),
      updatedBy: doc && doc.updatedBy && doc.updatedBy.name,
      updatedAt: doc && doc.updatedAt
    })
  } catch (err) {
    console.error('Store hours page error:', err)
    return res.status(500).send('Error loading store hours')
  }
})

// Body: { store, days: { monday: { closed, open, close }, ... } }
app.put(
  '/api/store-hours',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const cleaned = cleanStoreHours(req.body && req.body.days)
      if (cleaned.error) {
        return res.status(400).json({ success: false, error: cleaned.error })
      }

      await StoreHours.updateOne(
        { store: req.storeName },
        { $set: { days: cleaned.days, updatedBy: personRef(req.user) } },
        { upsert: true, runValidators: true }
      )

      return res.json({ success: true, days: cleaned.days })
    } catch (err) {
      console.error('Store hours save error:', err)
      return res.status(500).json({ success: false, error: 'The store hours could not be saved.' })
    }
  }
)

// ------------------------
// SEND TO PAYCHEX (userscript)
// ------------------------
//
// A Tampermonkey userscript running inside Paychex Flex Time's scheduler
// (as the signed-in admin) reads an approved week from these endpoints and
// adds each shift through Paychex's own scheduler request. Our login cookie
// isn't sent from Paychex's site, so the script uses a per-admin sync key.
// Every shift it adds is logged, so sending a week again skips those.

const PAYCHEX_SYNC_WEEKS_BACK = 1
const PAYCHEX_SYNC_WEEKS_AHEAD = 8

// '2026-10-05' + 510 minutes -> '2026-10-05 08:30:00' (minutes may pass midnight)
function paychexDateTime(ymd, minutes) {
  const date = addDaysYmd(ymd, Math.floor(minutes / 1440))
  const inDay = ((minutes % 1440) + 1440) % 1440
  return `${date} ${String(Math.floor(inDay / 60)).padStart(2, '0')}:${String(inDay % 60).padStart(2, '0')}:00`
}

const paychexShiftKey = (employeeNumber, start, end) => `${employeeNumber}|${start}|${end}`

// '2026-10-05 08:30:00', '2026-10-05 17:00:00' -> '8:30 AM to 5:00 PM'
function paychexShiftText(start, end) {
  const clock = value => {
    const match = /(\d{2}):(\d{2}):\d{2}$/.exec(String(value || ''))
    if (!match) return ''
    const hour = Number(match[1])
    return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`
  }
  return `${clock(start)} to ${clock(end)}`
}

// Sent-shift records (and their Paychex shift IDs) are kept for a month:
// deleted once their schedule week ended more than 31 days ago. Weeks that
// old can't be picked for sending any more, so nothing gets sent twice.
const PAYCHEX_SENT_KEEP_DAYS = 31

async function purgeOldPaychexSends() {
  // A week ends 6 days after its Monday
  const oldestKeptMonday = addDaysYmd(storeToday(), -(PAYCHEX_SENT_KEEP_DAYS + 6))
  await PaychexSentShift.deleteMany({ weekStart: { $lt: oldestKeptMonday } })
}

// {"ID":51374} -> 51374 (Paychex's reply to AddEditShift), or null
function paychexShiftIdFrom(value, response) {
  if (Number.isInteger(value) && value > 0) return value
  try {
    const id = JSON.parse(String(response || '')).ID
    return Number.isInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

// Authorization: Bearer <sync key> of an approved admin, or a manager (who
// can only read and send their own stores' schedules)
async function requirePaychexSyncKey(req, res, next) {
  try {
    const authorization = String(req.headers.authorization || '').trim()
    const key = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''

    if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) {
      return res.status(401).json({ success: false, error: 'A valid sync key is required. Create one on the Posted Schedules page.' })
    }

    const user = await User.findOne({ paychexSyncKeyHash: hashToken(key) }).lean()
    if (!user || !isApproved(user) || !['admin', 'manager'].includes(user.role)) {
      return res.status(401).json({ success: false, error: 'This sync key is not valid any more. Create a new one on the Posted Schedules page.' })
    }

    req.user = user
    next()
  } catch (err) {
    console.error('Paychex sync key error:', err)
    return res.status(401).json({ success: false, error: 'Sync key check failed.' })
  }
}

// Creates (or replaces) the signed-in admin's or manager's sync key; shown once
app.post('/api/paychex-sync/key', ...managerApi, async (req, res) => {
  try {
    const key = crypto.randomBytes(32).toString('base64url')
    await User.updateOne(
      { _id: req.user._id },
      { $set: { paychexSyncKeyHash: hashToken(key), paychexSyncKeyCreatedAt: new Date() } }
    )
    return res.json({ success: true, key })
  } catch (err) {
    console.error('Paychex sync key create error:', err)
    return res.status(500).json({ success: false, error: 'The sync key could not be created.' })
  }
})

app.delete('/api/paychex-sync/key', ...managerApi, async (req, res) => {
  try {
    await User.updateOne(
      { _id: req.user._id },
      { $unset: { paychexSyncKeyHash: 1, paychexSyncKeyCreatedAt: 1 } }
    )
    return res.json({ success: true })
  } catch (err) {
    console.error('Paychex sync key revoke error:', err)
    return res.status(500).json({ success: false, error: 'The sync key could not be removed.' })
  }
})

function paychexSyncView(sync) {
  if (!sync || !sync.sentAt) return null
  return {
    sentAt: sync.sentAt,
    sentBy: sync.sentBy && sync.sentBy.name,
    added: sync.added || 0,
    alreadySent: sync.alreadySent || 0,
    failed: sync.failed || 0,
    missingIds: sync.missingIds || 0
  }
}

// Approved weeks the userscript can send, newest first
app.get('/api/paychex-sync/weeks', requirePaychexSyncKey, async (req, res) => {
  try {
    const currentMonday = mondayOf(storeToday())
    const docs = await PostedSchedule.find({
      store: { $in: userStores(req.user) },
      weekStart: {
        $gte: addDaysYmd(currentMonday, -7 * PAYCHEX_SYNC_WEEKS_BACK),
        $lte: addDaysYmd(currentMonday, 7 * PAYCHEX_SYNC_WEEKS_AHEAD)
      },
      'approved.approvedAt': { $exists: true }
    })
      .select('store weekStart paychexSync')
      .sort({ weekStart: -1, store: 1 })
      .lean()

    return res.json({
      success: true,
      user: req.user.name,
      weeks: docs.map(doc => ({
        store: doc.store,
        weekStart: doc.weekStart,
        label: weekLabel(doc.weekStart, currentMonday),
        range: weekRangeText(doc.weekStart),
        lastSync: paychexSyncView(doc.paychexSync)
      }))
    })
  } catch (err) {
    console.error('Paychex sync weeks error:', err)
    return res.status(500).json({ success: false, error: 'Approved weeks could not be loaded.' })
  }
})

// One approved week as Paychex-ready shifts, with each person's saved
// Paychex IDs and whether the shift was already sent
app.get('/api/paychex-sync/shifts', requirePaychexSyncKey, async (req, res) => {
  try {
    const store = getCanonicalStoreName(req.query.store)
    const weekStart = String(req.query.week || '')

    if (!store || !canAccessStore(req.user, store)) {
      return res.status(403).json({ success: false, error: 'You do not have access to that store.' })
    }
    if (!isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Choose a week (it must start on a Monday).' })
    }

    const doc = await PostedSchedule.findOne({
      store, weekStart, 'approved.approvedAt': { $exists: true }
    })
      .select('store weekStart approved.snapshot.groups')
      .lean()

    if (!doc) {
      return res.status(404).json({ success: false, error: `${store} has no approved schedule for the week of ${weekRangeText(weekStart)}.` })
    }

    const [links, sent] = await Promise.all([
      PaychexEmployeeLink.find({ store }).lean(),
      PaychexSentShift.find({ store, weekStart })
        .select('shiftKey paychexShiftId employeeNumber employeeName paychexUserId ll1 start end')
        .lean()
    ])
    const linkByNumber = new Map(links.map(link => [link.employeeNumber, link]))
    const sentByKey = new Map(sent.map(entry => [entry.shiftKey, entry]))

    const shifts = approvedScheduleShifts(doc).map(({ group, employee, date, start, end, shift }) => {
      const employeeNumber = String(employee.employeeNumber || '').trim()
      const link = employeeNumber ? linkByNumber.get(employeeNumber) : null
      const startText = paychexDateTime(date, start)
      const endText = paychexDateTime(date, end)
      const shiftKey = employeeNumber ? paychexShiftKey(employeeNumber, startText, endText) : ''

      let status = 'ready'
      if (!employeeNumber) status = 'no-employee-number'
      else if (!link || !link.paychexUserId) status = 'no-paychex-ids'
      else if (typeof link.ll1 !== 'number') status = 'no-ll1'
      else if (sentByKey.has(shiftKey)) status = 'already-sent'

      const sentEntry = sentByKey.get(shiftKey)
      sentByKey.delete(shiftKey)

      return {
        shiftKey,
        employeeName: employee.name,
        employeeNumber,
        role: scheduleRoleLabel(group.type),
        date,
        shiftText: shift,
        start: startText,
        end: endText,
        paychexUserId: link && link.paychexUserId ? link.paychexUserId : null,
        ll1: link && typeof link.ll1 === 'number' ? link.ll1 : null,
        status,
        // Set when it can be removed from Paychex (most recently sent week)
        paychexShiftId: sentEntry && sentEntry.paychexShiftId ? sentEntry.paychexShiftId : null
      }
    })

    // Shifts sent to Paychex that are no longer on the approved schedule
    // (it changed after sending), so they can be removed there
    for (const entry of sentByKey.values()) {
      shifts.push({
        shiftKey: entry.shiftKey,
        employeeName: entry.employeeName || `#${entry.employeeNumber}`,
        employeeNumber: entry.employeeNumber,
        role: '',
        date: String(entry.start).slice(0, 10),
        shiftText: paychexShiftText(entry.start, entry.end),
        start: entry.start,
        end: entry.end,
        paychexUserId: entry.paychexUserId,
        ll1: entry.ll1,
        status: 'not-on-schedule',
        paychexShiftId: entry.paychexShiftId || null
      })
    }

    return res.json({
      success: true,
      store,
      weekStart,
      range: weekRangeText(weekStart),
      shifts
    })
  } catch (err) {
    console.error('Paychex sync shifts error:', err)
    return res.status(500).json({ success: false, error: 'The schedule could not be loaded.' })
  }
})

// Logs one shift the userscript just added, so it's never sent twice.
// Called right after each successful add, so a run that stops halfway is
// still recorded.
app.post('/api/paychex-sync/sent', requirePaychexSyncKey, async (req, res) => {
  try {
    const body = req.body || {}
    const store = getCanonicalStoreName(body.store)
    const weekStart = String(body.weekStart || '')

    if (!store || !canAccessStore(req.user, store)) {
      return res.status(403).json({ success: false, error: 'You do not have access to that store.' })
    }
    if (!isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Invalid week.' })
    }

    const employeeNumber = cleanText(body.employeeNumber, 32)
    const start = String(body.start || '')
    const end = String(body.end || '')
    const dateTime = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
    if (!employeeNumber || !dateTime.test(start) || !dateTime.test(end)) {
      return res.status(400).json({ success: false, error: 'Employee number, start and end are required.' })
    }

    const shiftKey = paychexShiftKey(employeeNumber, start, end)
    const paychexResponse = String(body.paychexResponse || '').slice(0, 2000)
    await PaychexSentShift.updateOne(
      { store, shiftKey },
      {
        $setOnInsert: {
          store,
          shiftKey,
          weekStart,
          employeeNumber,
          employeeName: cleanText(body.employeeName, 120),
          paychexUserId: Number.isInteger(body.paychexUserId) ? body.paychexUserId : null,
          ll1: Number.isInteger(body.ll1) ? body.ll1 : null,
          start,
          end,
          sentBy: personRef(req.user)
        },
        // The latest add's reply and shift ID (needed to remove it later)
        $set: {
          paychexResponse,
          paychexShiftId: paychexShiftIdFrom(body.paychexShiftId, paychexResponse)
        }
      },
      { upsert: true }
    )

    await purgeOldPaychexSends()

    return res.json({ success: true })
  } catch (err) {
    console.error('Paychex sent-shift log error:', err)
    return res.status(500).json({ success: false, error: 'The sent shift could not be logged.' })
  }
})

// The userscript removed a shift from Paychex (DeleteShift with its ID):
// forget it was sent, so a corrected shift can be sent in its place
app.post('/api/paychex-sync/removed', requirePaychexSyncKey, async (req, res) => {
  try {
    const body = req.body || {}
    const store = getCanonicalStoreName(body.store)
    const weekStart = String(body.weekStart || '')
    const paychexShiftId = Number(body.paychexShiftId)

    if (!store || !canAccessStore(req.user, store)) {
      return res.status(403).json({ success: false, error: 'You do not have access to that store.' })
    }
    if (!isMonday(weekStart) || !Number.isInteger(paychexShiftId) || paychexShiftId < 1) {
      return res.status(400).json({ success: false, error: 'A week and a Paychex shift ID are required.' })
    }

    const result = await PaychexSentShift.deleteOne({ store, weekStart, paychexShiftId })

    console.log('Paychex shift removed:', { store, weekStart, paychexShiftId, by: req.user.email })

    return res.json({ success: true, forgotten: result.deletedCount })
  } catch (err) {
    console.error('Paychex removed-shift log error:', err)
    return res.status(500).json({ success: false, error: 'The removal could not be recorded.' })
  }
})

// Admin "reset" on Posted Schedules: forgets that a week's shifts (or one
// person's) were sent, so the next preview offers them again. Nothing in
// Paychex changes; resending shifts that are still there duplicates them.
app.delete(
  '/api/paychex-sync/sent',
  ...adminApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const weekStart = String((req.body && req.body.weekStart) || '')
      const employeeNumber = cleanText(req.body && req.body.employeeNumber, 32)

      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose a week (it must start on a Monday).' })
      }

      const filter = { store, weekStart, ...(employeeNumber ? { employeeNumber } : {}) }
      const result = await PaychexSentShift.deleteMany(filter)

      // A whole-week reset also clears the week's "Sent to Paychex" summary
      if (!employeeNumber) {
        await PostedSchedule.updateOne({ store, weekStart }, { $unset: { paychexSync: 1 } })
      }

      return res.json({ success: true, reset: result.deletedCount })
    } catch (err) {
      console.error('Paychex sent-log reset error:', err)
      return res.status(500).json({ success: false, error: 'The send status could not be reset.' })
    }
  }
)

// Summary of a finished (or stopped) run, shown on Posted Schedules
app.post('/api/paychex-sync/result', requirePaychexSyncKey, async (req, res) => {
  try {
    const body = req.body || {}
    const store = getCanonicalStoreName(body.store)
    const weekStart = String(body.weekStart || '')

    if (!store || !canAccessStore(req.user, store)) {
      return res.status(403).json({ success: false, error: 'You do not have access to that store.' })
    }
    if (!isMonday(weekStart)) {
      return res.status(400).json({ success: false, error: 'Invalid week.' })
    }

    const count = value => Math.max(0, Math.min(10000, Math.floor(Number(value) || 0)))
    const failures = (Array.isArray(body.failures) ? body.failures : [])
      .slice(0, 100)
      .map(failure => ({
        employeeName: cleanText(failure && failure.employeeName, 120),
        date: cleanText(failure && failure.date, 10),
        reason: cleanText(failure && failure.reason, 300)
      }))

    const result = await PostedSchedule.updateOne(
      { store, weekStart, 'approved.approvedAt': { $exists: true } },
      {
        $set: {
          paychexSync: {
            sentAt: new Date(),
            sentBy: personRef(req.user),
            added: count(body.added),
            alreadySent: count(body.alreadySent),
            failed: count(body.failed),
            missingIds: count(body.missingIds),
            failures
          }
        }
      }
    )

    if (!result.matchedCount) {
      return res.status(404).json({ success: false, error: 'That week has no approved schedule.' })
    }
    return res.json({ success: true })
  } catch (err) {
    console.error('Paychex sync result error:', err)
    return res.status(500).json({ success: false, error: 'The result could not be saved.' })
  }
})

// The userscript itself (no secrets in it). Tampermonkey installs it from
// this URL and checks the same URL for updates.
app.get('/paychex-sync.user.js', (req, res) => {
  const base = String(process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '')
  res.type('application/javascript')
  res.set('Cache-Control', 'no-cache')
  return res.render('paychex-sync.user.js.ejs', {
    appBaseUrl: base,
    appHost: new URL(base).hostname
  })
})

// 'store|employeeNumber' -> { userId, name } for every existing link
async function getLinkOwners() {
  const users = await User.find({ 'rosterLinks.0': { $exists: true } })
    .select('name rosterLinks')
    .lean()

  const owners = new Map()
  for (const user of users) {
    for (const link of user.rosterLinks) {
      owners.set(`${link.store}|${link.employeeNumber}`, {
        userId: String(user._id),
        name: user.name
      })
    }
  }
  return owners
}

// Rosters with who (if anyone) each entry is already linked to, for the
// link dropdowns
function rostersForForm(rosters, owners) {
  return Object.fromEntries(
    Object.entries(rosters).map(([store, roster]) => [
      store,
      roster.map(entry => {
        const owner = owners.get(`${store}|${entry.employeeNumber}`)
        return { ...entry, linkedToId: owner ? owner.userId : '', linkedToName: owner ? owner.name : '' }
      })
    ])
  )
}

const nameWords = name =>
  String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean)

// Best roster entry for an account name: exact match, or same last name
// with a matching or similar first name ("Mike Smith" -> "Michael Smith").
// Entries already linked to someone else are skipped.
function suggestRosterMatch(accountName, roster, owners, store, targetUserId) {
  const account = nameWords(accountName)
  if (!account.length) return ''

  let best = ''
  let bestScore = 0

  for (const entry of roster) {
    const owner = owners.get(`${store}|${entry.employeeNumber}`)
    if (owner && owner.userId !== String(targetUserId)) continue

    const words = nameWords(entry.name)
    let score = 0

    if (words.join(' ') === account.join(' ')) {
      score = 100
    } else if (words.length && words[words.length - 1] === account[account.length - 1]) {
      score = 50
      if (words[0] === account[0]) score += 30
      else if (words[0].startsWith(account[0]) || account[0].startsWith(words[0])) score += 20
      else if (words[0][0] === account[0][0]) score += 5
    }

    if (score > bestScore) {
      bestScore = score
      best = entry.employeeNumber
    }
  }

  return best
}

function suggestionsFor(user, stores, rosters, owners) {
  const current = Object.fromEntries(
    (user.rosterLinks || []).map(link => [link.store, link.employeeNumber])
  )

  return Object.fromEntries(
    stores.map(store => [
      store,
      current[store] ||
        suggestRosterMatch(user.name, rosters[store] || [], owners, store, user._id)
    ])
  )
}

// Reads link_<store> fields for the stores being granted and checks them.
// Returns { links } or { error }.
async function readRosterLinks(body, { role, stores, targetUserId }) {
  if (!LINKED_ROLES.includes(role)) return { links: [] }

  const allStores = stores.includes(ALL_STORES_VALUE)
  const storeList = allStores ? STORE_LIST : stores
  const rosters = await getRosters(storeList)
  const owners = await getLinkOwners()
  const links = []

  for (const store of storeList) {
    const employeeNumber = String(body[`link_${store}`] || '').trim()
    if (!employeeNumber) continue

    if (!rosters[store].some(entry => entry.employeeNumber === employeeNumber)) {
      return { error: `Employee #${employeeNumber} is not on the ${store} roster.` }
    }

    const owner = owners.get(`${store}|${employeeNumber}`)
    if (owner && owner.userId !== String(targetUserId)) {
      return { error: `${store} #${employeeNumber} is already linked to ${owner.name}.` }
    }

    links.push({ store, employeeNumber })
  }

  if (role === 'employee') {
    const missing = allStores
      ? (links.length ? [] : ['at least one store'])
      : storeList.filter(store => !links.some(link => link.store === store))

    if (missing.length) {
      return {
        error: `Employees must be linked to their roster entry for ${missing.join(', ')}. ` +
          'If they are not on the roster yet, a manager needs to add them on the Schedule page ' +
          'with an employee number first.'
      }
    }
  }

  return { links }
}

// "Hamden #1042 Michael Smith" style descriptions of an account's links
function describeRosterLinks(user, rosters) {
  return (user.rosterLinks || []).map(link => {
    const entry = (rosters[link.store] || [])
      .find(item => item.employeeNumber === link.employeeNumber)
    return {
      store: link.store,
      employeeNumber: link.employeeNumber,
      name: entry ? entry.name : '(no longer on the roster)'
    }
  })
}

// ------------------------
// TIME OFF & AVAILABILITY
// ------------------------
//
// Employees and managers request time off (a date or range, all day or
// between two times) and set their regular weekly availability. Managers
// of any store they're linked to, or an admin, approve or deny. Approved
// time off and availability are shown on the Schedule page for the week
// being posted, and assigning someone against them raises a warning.

const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/
const MAX_TIME_OFF_DAYS = 31
const MAX_PENDING_TIME_OFF = 20
const AVAILABILITY_MODES = ['all', 'none', 'hours']

const minutesOfDay = value => {
  const match = TIME_OF_DAY.exec(String(value || ''))
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

// '16:30' -> '4:30 PM'
function formatTimeOfDay(value) {
  const minutes = minutesOfDay(value)
  if (minutes == null) return ''
  const hours = Math.floor(minutes / 60)
  const suffix = hours >= 12 ? 'PM' : 'AM'
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${suffix}`
}

function describeTimeOffDates(request) {
  const format = ymd => formatYmd(ymd, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const dates = request.startDate === request.endDate
    ? format(request.startDate)
    : `${format(request.startDate)} – ${format(request.endDate)}`

  return request.allDay
    ? `${dates}, all day`
    : `${dates}, ${formatTimeOfDay(request.startTime)} – ${formatTimeOfDay(request.endTime)}`
}

// Builds a week pattern from form fields mode_<day>, start_<day>, end_<day>.
// Returns { pattern } or { error }.
function readAvailabilityPattern(body) {
  const pattern = {}

  for (const day of SCHEDULE_DAY_KEYS) {
    const mode = String(body[`mode_${day}`] || 'all')
    if (!AVAILABILITY_MODES.includes(mode)) {
      return { error: 'Choose a valid option for each day.' }
    }

    if (mode === 'hours') {
      const start = String(body[`start_${day}`] || '')
      const end = String(body[`end_${day}`] || '')
      const startMinutes = minutesOfDay(start)
      const endMinutes = minutesOfDay(end)

      if (startMinutes == null || endMinutes == null || endMinutes <= startMinutes) {
        const label = day.charAt(0).toUpperCase() + day.slice(1)
        return { error: `Enter a start and end time for ${label}, with the end after the start.` }
      }

      pattern[day] = { mode, start, end }
    } else {
      pattern[day] = { mode }
    }
  }

  return { pattern }
}

function describeAvailabilityDay(entry) {
  if (!entry || entry.mode === 'all') return 'Available all day'
  if (entry.mode === 'none') return 'Not available'
  return `Only ${formatTimeOfDay(entry.start)} – ${formatTimeOfDay(entry.end)}`
}

// Managers of any of these stores, or admins, may review
function canReviewForLinks(user, links) {
  if (!isApproved(user)) return false
  if (user.role === 'admin') return true
  if (user.role !== 'manager') return false
  return (links || []).some(link => canAccessStore(user, link.store))
}

// Stores whose requests this approver sees
const reviewStoresFor = user => userStores(user)

async function pendingTimeOffCount(user) {
  if (!isApproved(user) || !['admin', 'manager'].includes(user.role)) return 0
  const stores = reviewStoresFor(user)

  const [timeOff, availability, swaps] = await Promise.all([
    TimeOffRequest.countDocuments({ status: 'pending', 'links.store': { $in: stores } }),
    EmployeeAvailability.countDocuments({
      'pending.submittedAt': { $exists: true },
      'pending.links.store': { $in: stores }
    }),
    ShiftSwap.countDocuments({
      status: 'awaiting-manager',
      store: { $in: stores },
      weekStart: { $gte: addDaysYmd(mondayOf(storeToday()), -7) }
    })
  ])

  return timeOff + availability + swaps
}

// ---------- the requester's own page ----------

app.get('/time-off', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  const links = req.user.rosterLinks || []
  const rosters = await getRosters([...new Set(links.map(link => link.store))])

  const requests = await TimeOffRequest.find({ 'user.userId': req.user._id })
    .sort({ startDate: -1 })
    .limit(50)
    .lean()

  const availability = await EmployeeAvailability.findOne({ 'user.userId': req.user._id }).lean()
  const today = storeToday()

  res.render('time-off.ejs', {
    user: req.user,
    links: describeRosterLinks(req.user, rosters),
    today,
    requests: requests.map(request => ({
      id: String(request._id),
      when: describeTimeOffDates(request),
      note: request.note || '',
      status: request.status,
      reviewNote: request.review && request.review.note,
      reviewedBy: request.review && request.review.by && request.review.by.name,
      canCancel: request.status === 'pending' ||
        (request.status === 'approved' && request.startDate >= today)
    })),
    availability,
    dayKeys: SCHEDULE_DAY_KEYS,
    describeAvailabilityDay,
    homePath: homePathFor(req.user),
    message: req.query.message || '',
    error: req.query.error || ''
  })
})

app.post('/time-off', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  try {
    const links = req.user.rosterLinks || []
    if (!links.length) {
      return redirectWithMessage(res, '/time-off', {
        error: 'Your account is not linked to a store roster yet. Ask a manager or admin to link it.'
      })
    }

    const startDate = String(req.body.startDate || '')
    const endDate = String(req.body.endDate || '') || startDate
    const allDay = req.body.allDay !== 'no'
    const today = storeToday()

    if (!parseYmd(startDate) || !parseYmd(endDate)) {
      return redirectWithMessage(res, '/time-off', { error: 'Choose the date(s) you need off.' })
    }
    if (endDate < startDate) {
      return redirectWithMessage(res, '/time-off', { error: 'The end date must be on or after the start date.' })
    }
    if (startDate < today) {
      return redirectWithMessage(res, '/time-off', { error: 'Time off can only be requested for today or later.' })
    }
    if (endDate > addDaysYmd(startDate, MAX_TIME_OFF_DAYS - 1)) {
      return redirectWithMessage(res, '/time-off', {
        error: `A single request can cover up to ${MAX_TIME_OFF_DAYS} days.`
      })
    }

    let startTime = ''
    let endTime = ''
    if (!allDay) {
      startTime = String(req.body.startTime || '')
      endTime = String(req.body.endTime || '')
      const startMinutes = minutesOfDay(startTime)
      const endMinutes = minutesOfDay(endTime)
      if (startMinutes == null || endMinutes == null || endMinutes <= startMinutes) {
        return redirectWithMessage(res, '/time-off', {
          error: 'Enter the hours you need off, with the end after the start.'
        })
      }
    }

    const pendingCount = await TimeOffRequest.countDocuments({
      'user.userId': req.user._id,
      status: 'pending'
    })
    if (pendingCount >= MAX_PENDING_TIME_OFF) {
      return redirectWithMessage(res, '/time-off', {
        error: `You already have ${MAX_PENDING_TIME_OFF} requests waiting. Wait for some to be reviewed.`
      })
    }

    await TimeOffRequest.create({
      user: personRef(req.user),
      links: links.map(link => ({ store: link.store, employeeNumber: link.employeeNumber })),
      startDate,
      endDate,
      allDay,
      startTime: allDay ? undefined : startTime,
      endTime: allDay ? undefined : endTime,
      note: cleanText(req.body.note, 500),
      status: 'pending'
    })

    return redirectWithMessage(res, '/time-off', { message: 'Time-off request sent for approval.' })
  } catch (err) {
    console.error('Time-off request error:', err)
    return redirectWithMessage(res, '/time-off', { error: 'The request could not be saved.' })
  }
})

app.post('/time-off/:id/cancel', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return redirectWithMessage(res, '/time-off', { error: 'Request not found.' })
  }

  const result = await TimeOffRequest.updateOne(
    {
      _id: req.params.id,
      'user.userId': req.user._id,
      $or: [
        { status: 'pending' },
        { status: 'approved', startDate: { $gte: storeToday() } }
      ]
    },
    { $set: { status: 'cancelled' } }
  )

  return redirectWithMessage(res, '/time-off', result.modifiedCount
    ? { message: 'Request cancelled.' }
    : { error: 'That request can no longer be cancelled.' })
})

app.post('/time-off/availability', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  const links = req.user.rosterLinks || []
  if (!links.length) {
    return redirectWithMessage(res, '/time-off', {
      error: 'Your account is not linked to a store roster yet. Ask a manager or admin to link it.'
    })
  }

  const { pattern, error } = readAvailabilityPattern(req.body)
  if (error) return redirectWithMessage(res, '/time-off', { error })

  await EmployeeAvailability.updateOne(
    { 'user.userId': req.user._id },
    {
      $set: {
        user: personRef(req.user),
        pending: {
          pattern,
          note: cleanText(req.body.note, 500),
          submittedAt: new Date(),
          links: links.map(link => ({ store: link.store, employeeNumber: link.employeeNumber }))
        }
      }
    },
    { upsert: true }
  )

  return redirectWithMessage(res, '/time-off', { message: 'Availability change sent for approval.' })
})

app.post('/time-off/availability/withdraw', ...approvedPage, requireRole('employee', 'manager'), async (req, res) => {
  await EmployeeAvailability.updateOne(
    { 'user.userId': req.user._id },
    { $unset: { pending: 1 } }
  )
  return redirectWithMessage(res, '/time-off', { message: 'Availability change withdrawn.' })
})

// ---------- approvers ----------

app.get('/time-off-requests', ...approvedPage, requireRole('manager'), async (req, res) => {
  const stores = reviewStoresFor(req.user)
  const today = storeToday()
  const rosters = await getRosters(stores)

  // "Hamden: Michael Smith (#2001)" for each linked store this approver covers
  const who = links => (links || [])
    .filter(link => stores.includes(link.store))
    .map(link => {
      const entry = (rosters[link.store] || []).find(item => item.employeeNumber === link.employeeNumber)
      return `${link.store}: ${entry ? entry.name : 'not on roster'} (#${link.employeeNumber})`
    })
    .join(', ')

  const swapFrom = addDaysYmd(mondayOf(today), -7)
  const [openSwaps, recentSwaps] = await Promise.all([
    ShiftSwap.find({ status: { $in: SWAP_OPEN }, store: { $in: stores }, weekStart: { $gte: swapFrom } })
      .sort({ createdAt: 1 }).limit(200).lean(),
    ShiftSwap.find({ status: { $in: ['approved', 'denied'] }, store: { $in: stores }, weekStart: { $gte: swapFrom } })
      .sort({ 'decision.at': -1 }).limit(30).lean()
  ])
  const swapCard = swap => {
    const view = swapView(swap, req.user)
    const partOfIt = req.user.role !== 'admin' && (view.mine || view.forMe)
    return { ...view, canDecide: !partOfIt }
  }

  const [pendingTimeOff, pendingAvailability, upcoming] = await Promise.all([
    TimeOffRequest.find({ status: 'pending', 'links.store': { $in: stores } })
      .sort({ startDate: 1 }).limit(200).lean(),
    EmployeeAvailability.find({
      'pending.submittedAt': { $exists: true },
      'pending.links.store': { $in: stores }
    }).sort({ 'pending.submittedAt': 1 }).limit(200).lean(),
    TimeOffRequest.find({ status: 'approved', endDate: { $gte: today }, 'links.store': { $in: stores } })
      .sort({ startDate: 1 }).limit(200).lean()
  ])

  res.render('time-off-requests.ejs', {
    user: req.user,
    openSwaps: openSwaps.map(swapCard),
    recentSwaps: recentSwaps.map(swapCard),
    pendingTimeOff: pendingTimeOff.map(request => ({
      id: String(request._id),
      name: request.user && request.user.name,
      who: who(request.links),
      when: describeTimeOffDates(request),
      note: request.note || '',
      requestedAt: request.createdAt
    })),
    pendingAvailability: pendingAvailability.map(doc => ({
      id: String(doc._id),
      name: doc.user && doc.user.name,
      who: who(doc.pending.links),
      note: doc.pending.note || '',
      submittedAt: doc.pending.submittedAt,
      days: SCHEDULE_DAY_KEYS.map(day => ({
        day,
        now: describeAvailabilityDay(doc.approved && doc.approved.pattern && doc.approved.pattern[day]),
        requested: describeAvailabilityDay(doc.pending.pattern && doc.pending.pattern[day])
      }))
    })),
    upcoming: upcoming.map(request => ({
      name: request.user && request.user.name,
      who: who(request.links),
      when: describeTimeOffDates(request),
      note: request.note || '',
      approvedBy: request.review && request.review.by && request.review.by.name
    })),
    message: req.query.message || '',
    error: req.query.error || ''
  })
})

async function decideTimeOff(req, res, decision) {
  const back = '/time-off-requests'
  if (!mongoose.isValidObjectId(req.params.id)) {
    return redirectWithMessage(res, back, { error: 'Request not found.' })
  }

  const request = await TimeOffRequest.findById(req.params.id).lean()
  if (!request || request.status !== 'pending' || !canReviewForLinks(req.user, request.links)) {
    return redirectWithMessage(res, back, { error: 'Request not found or already reviewed.' })
  }

  const note = cleanText(req.body.note, 500)
  if (decision === 'denied' && !note) {
    return redirectWithMessage(res, back, { error: 'Enter a reason to deny the request.' })
  }

  const result = await TimeOffRequest.updateOne(
    { _id: request._id, status: 'pending' },
    { $set: { status: decision, review: { by: personRef(req.user), at: new Date(), note } } }
  )

  return redirectWithMessage(res, back, result.modifiedCount
    ? { message: `${decision === 'approved' ? 'Approved' : 'Denied'} time off for ${request.user.name}.` }
    : { error: 'That request was already reviewed.' })
}

app.post('/time-off-requests/:id/approve', ...approvedPage, requireRole('manager'),
  (req, res) => decideTimeOff(req, res, 'approved'))
app.post('/time-off-requests/:id/deny', ...approvedPage, requireRole('manager'),
  (req, res) => decideTimeOff(req, res, 'denied'))

async function decideAvailability(req, res, decision) {
  const back = '/time-off-requests'
  if (!mongoose.isValidObjectId(req.params.id)) {
    return redirectWithMessage(res, back, { error: 'Request not found.' })
  }

  const doc = await EmployeeAvailability.findById(req.params.id).lean()
  if (!doc || !doc.pending || !doc.pending.submittedAt || !canReviewForLinks(req.user, doc.pending.links)) {
    return redirectWithMessage(res, back, { error: 'Request not found or already reviewed.' })
  }

  const note = cleanText(req.body.note, 500)
  if (decision === 'denied' && !note) {
    return redirectWithMessage(res, back, { error: 'Enter a reason to deny the change.' })
  }

  const now = new Date()
  const update = {
    $set: { lastDecision: { decision, by: personRef(req.user), at: now, note } },
    $unset: { pending: 1 }
  }
  if (decision === 'approved') {
    update.$set.approved = { pattern: doc.pending.pattern, by: personRef(req.user), at: now }
  }

  // Only decide the version that was reviewed
  const result = await EmployeeAvailability.updateOne(
    { _id: doc._id, 'pending.submittedAt': doc.pending.submittedAt },
    update
  )

  return redirectWithMessage(res, back, result.modifiedCount
    ? { message: `${decision === 'approved' ? 'Approved' : 'Denied'} availability for ${doc.user.name}.` }
    : { error: 'That change was updated or already reviewed.' })
}

app.post('/availability-requests/:id/approve', ...approvedPage, requireRole('manager'),
  (req, res) => decideAvailability(req, res, 'approved'))
app.post('/availability-requests/:id/deny', ...approvedPage, requireRole('manager'),
  (req, res) => decideAvailability(req, res, 'denied'))

// ---------- the Schedule page ----------

// Approved time off overlapping a week, and everyone's approved weekly
// availability, by roster name, for one store
app.get(
  '/api/time-off-schedule',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = req.storeName
      const weekStart = String(req.query.week || '')
      if (!isMonday(weekStart)) {
        return res.status(400).json({ success: false, error: 'Choose the Monday the week starts on.' })
      }
      const weekEnd = addDaysYmd(weekStart, 6)

      const roster = await getStoreRoster(store)
      const nameOf = number => {
        const entry = roster.find(item => item.employeeNumber === number)
        return entry ? entry.name : ''
      }
      const linkFor = links => (links || []).find(link => link.store === store)

      const requests = await TimeOffRequest.find({
        status: 'approved',
        'links.store': store,
        startDate: { $lte: weekEnd },
        endDate: { $gte: weekStart }
      }).lean()

      const timeOff = []
      for (const request of requests) {
        const link = linkFor(request.links)
        const name = link && nameOf(link.employeeNumber)
        if (!name) continue

        SCHEDULE_DAY_KEYS.forEach((day, index) => {
          const date = addDaysYmd(weekStart, index)
          if (date < request.startDate || date > request.endDate) return
          timeOff.push({
            name,
            day,
            date,
            allDay: request.allDay !== false,
            startTime: request.allDay === false ? request.startTime : '',
            endTime: request.allDay === false ? request.endTime : '',
            note: request.note || ''
          })
        })
      }

      // Availability for everyone linked to this store
      const linkedUsers = await User.find({ 'rosterLinks.store': store })
        .select('rosterLinks')
        .lean()
      const docs = await EmployeeAvailability.find({
        'user.userId': { $in: linkedUsers.map(u => u._id) },
        'approved.pattern': { $exists: true }
      }).lean()

      const availability = {}
      for (const doc of docs) {
        const linkedUser = linkedUsers.find(u => String(u._id) === String(doc.user.userId))
        const link = linkedUser && linkFor(linkedUser.rosterLinks)
        const name = link && nameOf(link.employeeNumber)
        if (name) availability[name] = doc.approved.pattern
      }

      return res.json({
        success: true,
        weekStart,
        timeOff,
        availability,
        pendingCount: await pendingTimeOffCount(req.user)
      })
    } catch (err) {
      console.error('Time-off schedule error:', err)
      return res.status(500).json({ success: false, error: 'Time off could not be loaded.' })
    }
  }
)

// ------------------------
// ACCESS REQUESTS
// ------------------------

// Milliseconds until the user may submit another access request (0 = now)
function accessRequestWaitMs(user) {
  const requestedAt =
    user && user.accessRequest && user.accessRequest.requestedAt

  if (!requestedAt) return 0

  return Math.max(
    0,
    new Date(requestedAt).getTime() + ACCESS_REQUEST_INTERVAL_MS - Date.now()
  )
}

app.get('/request-access', requireAuth, (req, res) => {
  if (!req.user.emailVerified || isApproved(req.user)) {
    return res.redirect(homePathFor(req.user))
  }

  const waitMs = accessRequestWaitMs(req.user)

  res.render('request-access.ejs', {
    user: req.user,
    roles: ACCESS_ROLES,
    roleLabels: ROLE_LABELS,
    storeList: STORE_LIST,
    formatStores,
    error: req.query.error || '',
    nextRequestWait: waitMs ? formatWait(waitMs) : ''
  })
})

app.post('/request-access', requireAuth, async (req, res) => {
  try {
    if (!req.user.emailVerified || isApproved(req.user)) {
      return res.redirect(homePathFor(req.user))
    }

    const role = String(req.body.role || '')
    const stores = normalizeStoreList(req.body.stores)
    const note = String(req.body.note || '').trim().slice(0, 500)

    if (!ACCESS_ROLES.includes(role)) {
      return redirectWithMessage(res, '/request-access', { error: 'Choose a role.' })
    }

    if (!stores.length) {
      return redirectWithMessage(res, '/request-access', {
        error: 'Choose at least one store.'
      })
    }

    // One request per 6 hours. Claimed atomically so simultaneous
    // submissions can't both go through.
    const now = new Date()
    const user = await User.findOneAndUpdate(
      {
        _id: req.user._id,
        $or: [
          { 'accessRequest.requestedAt': null },
          {
            'accessRequest.requestedAt': {
              $lte: new Date(now.getTime() - ACCESS_REQUEST_INTERVAL_MS)
            }
          }
        ]
      },
      {
        $set: {
          accessStatus: 'pending',
          accessRequest: {
            role,
            stores,
            note,
            requestedAt: now
          }
        }
      },
      { returnDocument: 'after', runValidators: true }
    )

    if (!user) {
      const wait = accessRequestWaitMs(req.user)
      return redirectWithMessage(res, '/request-access', {
        error: `You can submit another request in ${formatWait(wait)}.`
      })
    }

    // Email failures must not block the request
    notifyApprovers(user).catch(err =>
      console.error('Access request notification failed:', err)
    )

    return res.redirect('/request-access')
  } catch (err) {
    console.error('Access request error:', err)
    return redirectWithMessage(res, '/request-access', {
      error: 'Your request could not be submitted.'
    })
  }
})

// Whether an approver may see a pending request at all (admins only)
function canSeeRequest(approver, request) {
  return approver.role === 'admin'
}

app.get(
  '/access-requests',
  ...adminPage,
  async (req, res) => {
    const pending = await User.find({ accessStatus: 'pending' })
      .select('name email accessRequest rosterLinks')
      .sort({ 'accessRequest.requestedAt': 1 })
      .lean()

    const isAdmin = req.user.role === 'admin'
    const grantableStores = userStores(req.user)
    const rosters = await getRosters(grantableStores)
    const owners = await getLinkOwners()

    const requests = pending
      .filter(u => canSeeRequest(req.user, u.accessRequest || {}))
      .map(u => ({
        ...u,
        linkSuggestions: suggestionsFor(u, grantableStores, rosters, owners)
      }))

    res.render('access-requests.ejs', {
      user: req.user,
      requests,
      rosters: rostersForForm(rosters, owners),
      grantableRoles: isAdmin ? ACCESS_ROLES : [],
      grantableStores: userStores(req.user),
      canGrantAll: hasAllStores(req.user),
      roleLabels: ROLE_LABELS,
      formatStores,
      message: req.query.message || '',
      error: req.query.error || ''
    })
  }
)

async function loadPendingRequest(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    redirectWithMessage(res, '/access-requests', { error: 'Request not found.' })
    return null
  }

  const target = await User.findById(req.params.id)

  if (
    !target ||
    target.accessStatus !== 'pending' ||
    !canSeeRequest(req.user, target.accessRequest || {})
  ) {
    redirectWithMessage(res, '/access-requests', { error: 'Request not found.' })
    return null
  }

  return target
}

app.post(
  '/access-requests/:id/approve',
  ...adminPage,
  async (req, res) => {
    try {
      const target = await loadPendingRequest(req, res)
      if (!target) return

      if (!target.emailVerified) {
        return redirectWithMessage(res, '/access-requests', {
          error: `${target.email} has not verified their email yet.`
        })
      }

      const role = String(req.body.role || '')
      let stores = normalizeStoreList(req.body.stores)

      if (role === 'admin') {
        stores = [ALL_STORES_VALUE]
      }

      if (!ACCESS_ROLES.includes(role) || !stores.length) {
        return redirectWithMessage(res, '/access-requests', {
          error: 'Choose a role and at least one store.'
        })
      }

      if (!canApprove(req.user, role, stores)) {
        return redirectWithMessage(res, '/access-requests', {
          error: `You cannot grant ${ROLE_LABELS[role]} access for ${formatStores(stores)}.`
        })
      }

      const linkResult = await readRosterLinks(req.body, {
        role,
        stores,
        targetUserId: target._id
      })

      if (linkResult.error) {
        return redirectWithMessage(res, '/access-requests', { error: linkResult.error })
      }

      target.role = role
      target.stores = stores
      target.rosterLinks = linkResult.links
      target.accessStatus = 'approved'
      target.accessReview = {
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        decision: 'approved'
      }
      await target.save()

      notifyRequester(target, 'approved').catch(err =>
        console.error('Approval email failed:', err)
      )

      return redirectWithMessage(res, '/access-requests', {
        message: `Approved ${target.email} as ${ROLE_LABELS[role]} for ${formatStores(stores)}.`
      })
    } catch (err) {
      console.error('Approve access error:', err)
      return redirectWithMessage(res, '/access-requests', {
        error: 'Could not approve the request.'
      })
    }
  }
)

app.post(
  '/access-requests/:id/deny',
  ...adminPage,
  async (req, res) => {
    try {
      const target = await loadPendingRequest(req, res)
      if (!target) return

      const reason = String(req.body.reason || '').trim().slice(0, 500)

      target.accessStatus = 'denied'
      target.accessReview = {
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        decision: 'denied',
        reason
      }
      await target.save()

      notifyRequester(target, 'denied', reason).catch(err =>
        console.error('Denial email failed:', err)
      )

      return redirectWithMessage(res, '/access-requests', {
        message: `Denied the request from ${target.email}.`
      })
    } catch (err) {
      console.error('Deny access error:', err)
      return redirectWithMessage(res, '/access-requests', {
        error: 'Could not deny the request.'
      })
    }
  }
)

// ------------------------
// API ROUTES (JWT-PROTECTED)
// ------------------------

// Effective month map state
app.get('/api/month', ...floorSpaceApi('vendor', 'manager'), async (req, res) => {
  const { month, map } = req.query

  if (!month || !map) {
    return res.status(400).json({ error: 'month and map are required' })
  }

  try {
    const reservedRows = await ItemMonthStatus.find({
      month,
      map_id: map,
      status: 'reserved'
    })
      .select('item_id status -_id')
      .lean()

    const requestedDocs = await ItemRequest.find({
      month,
      map_id: map,
      status: 'requested'
    })
      .select('item_id')
      .lean()

    const reservedSet = new Set(reservedRows.map(r => r.item_id))

    const requestedRows = [...new Set(
      requestedDocs
        .map(r => r.item_id)
        .filter(itemId => !reservedSet.has(itemId))
    )].map(item_id => ({
      item_id,
      status: 'requested'
    }))


    res.json([...reservedRows, ...requestedRows])
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Create request
app.post('/api/request', ...floorSpaceApi('vendor', 'manager'), async (req, res) => {
  
  const { item_id, month, brand, products, map } = req.body
  const user = req.user.name

  // Every field must be plain text (not an array or object)
  if ([item_id, month, brand, products, map].some(value => typeof value !== 'string')) {
    return res.status(400).json({
      error: 'item_id, month, brand, products, and map must be text'
    })
  }

  if (!/^\d{4}-\d{2}$/.test(month) || brand.length > 200 || products.length > 1000) {
    return res.status(400).json({
      error: 'Use a YYYY-MM month and keep brand/products short'
    })
  }

  if (!item_id || !month || !brand || !products || !map) {
    console.log("❌ Missing field!")
    return res.status(400).json({
      error: 'item_id, month, brand, products, and map are required'
    })
  }

  try {
    const itemExists = await Item.exists({ item_id })
    if (!itemExists) {
      return res.status(400).json({ error: 'Invalid item_id' })
    }

    const reserved = await ItemMonthStatus.exists({
      map_id: map,
      item_id,
      month,
      status: 'reserved'
    })

    if (reserved) {
      return res.status(409).json({ error: 'This spot is already reserved for that month' })
    }

    await ItemRequest.create({
      map_id: map,
      item_id,
      month,
      userId: req.user._id,
      user,
      brand,
      products,
      status: 'requested'
    })


    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Pending requests for admin review
app.get('/api/requests', ...floorSpaceApi('manager'), async (req, res) => {
  const { month, map } = req.query

  if (!month || !map) {
    return res.status(400).json({ error: 'month and map are required' })
  }

  try {
    
    const rows = await ItemRequest.find({
      month,
      map_id: map,
      status: 'requested'
    })
      .select('item_id month user brand products status created_at')
      .sort({ item_id: 1, created_at: 1 })
      .lean()


    res.json(rows)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Approve request (admin only)
app.post(
  '/api/approve',
  ...floorSpaceApi('manager'),
  requireItemRequestStore,
  async (req, res) => {
  // The spot, month and map come from the stored request, never from the
  // browser, so approving one request can't reserve a different spot
  const request_id = req.itemRequest._id
  const { item_id, month, map_id: map } = req.itemRequest

  if (req.body.map && req.body.map !== map) {
    return res.status(400).json({
      error: 'The request does not belong to this map'
    })
  }

  try {
    // 1) Approve selected request
    await ItemRequest.findByIdAndUpdate(request_id, {
      status: 'reserved'
    })

    // 2) Reject competing requests
    await ItemRequest.updateMany(
      {
        item_id,
        month,
        map_id: map,
        _id: { $ne: request_id },
        status: 'requested'
      },
      {
        $set: { status: 'rejected' }
      }
    )

    // 3) Mark final map state reserved
    await ItemMonthStatus.findOneAndUpdate(
      {
        map_id: map,
        item_id,
        month
      },
      {
        $set: {
          status: 'reserved',
          updated_at: new Date()
        }
      },
      {
        upsert: true,
        returnDocument: 'after'
      }
    )


    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Reject request (managers/admins of the request's store)
app.post(
  '/api/reject',
  ...approvedApi,
  requireRoleApi('manager'),
  requireItemRequestStore,
  async (req, res) => {
  const { request_id } = req.body

  if (!request_id) {
    return res.status(400).json({ error: 'request_id is required' })
  }

  try {
    
    await ItemRequest.findByIdAndUpdate(request_id, {
      status: 'rejected'
    })


    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Current user's own requests
app.get('/api/user-requests', ...approvedApi, requireRoleApi('vendor', 'manager'), async (req, res) => {
  try {
    const rows = await ItemRequest.find({
      userId: req.user._id
    })
      .select('map_id item_id brand products status month created_at')
      .sort({ created_at: -1 })
      .lean()


    res.json(rows)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// Final page data
app.get('/api/final-data', ...floorSpaceApi('manager'), async (req, res) => {
  try {
    const { month, map } = req.query

    const rows = await ItemRequest.find({
      month,
      map_id: map
    })
      .select('item_id user brand products status created_at')
      .sort({ item_id: 1 })
      .lean()


    res.json(rows)
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})










function getNextMonthKey() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-based

  const next = new Date(year, month + 1, 1);
  const yyyy = next.getFullYear();
  const mm = String(next.getMonth() + 1).padStart(2, '0');

  return `${yyyy}-${mm}`;
}

async function sendNextMonthRequestsSummaryEmail() {
  const nextMonth =
    getNextMonthKey();

  const mapOrder = [
    'branford',
    'Hamden',
    'New Haven',
    'New Milford',
    'stratford'
  ];

  const summary =
    await ItemRequest.aggregate([
      {
        $match: {
          status:
            'requested',

          month:
            nextMonth
        }
      },
      {
        $group: {
          _id:
            '$map_id',

          count: {
            $sum: 1
          }
        }
      }
    ]);

  const counts = {
    branford: 0,
    Hamden: 0,
    'New Haven': 0,
    'New Milford': 0,
    stratford: 0
  };

  for (const row of summary) {
    if (
      Object.prototype.hasOwnProperty.call(
        counts,
        row._id
      )
    ) {
      counts[row._id] =
        Number(row.count || 0);
    }
  }

  const totalPending =
    mapOrder.reduce(
      (sum, map) =>
        sum +
        Number(counts[map] || 0),
      0
    );

  if (totalPending === 0) {
    console.log(
      `[next-month-email] No pending ` +
      `requests for ${nextMonth}; ` +
      `email not sent.`
    );

    return {
      sent: false,
      reason:
        'NO_PENDING_REQUESTS'
    };
  }

  const recipient =
    String(
      process.env
        .NEXT_MONTH_REQUESTS_TO || ''
    ).trim();

  if (!recipient) {
    throw new Error(
      'NEXT_MONTH_REQUESTS_TO is not configured.'
    );
  }

  const subject =
    `Pending requests for ${nextMonth}`;

  const applicationUrl =
    process.env.APP_BASE_URL ||
    'https://floor-space-requests-app.onrender.com';

  const text = [
    'Hi Zach,',
    '',
    `There are currently ${totalPending} ` +
      `pending request${
        totalPending === 1
          ? ''
          : 's'
      } for next month (${nextMonth}).`,
    '',
    `Branford: ${counts.branford}`,
    `Hamden: ${counts.Hamden}`,
    `New Haven: ${counts['New Haven']}`,
    `New Milford: ${counts['New Milford']}`,
    `Stratford: ${counts.stratford}`,
    '',
    `Open the application: ${applicationUrl}`,
    '',
    'Sent automatically from the Delaney App.'
  ].join('\n');

  const html = `
    <div
      style="
        max-width:600px;
        margin:0 auto;
        padding:24px;
        font-family:Arial,Helvetica,sans-serif;
        color:#172033;
      "
    >
      <h2 style="color:#17365d;">
        Pending requests for ${nextMonth}
      </h2>

      <p>
        Hi Zach,
      </p>

      <p>
        There are currently
        <strong>${totalPending}</strong>
        pending request${
          totalPending === 1
            ? ''
            : 's'
        } for next month.
      </p>

      <ul>
        <li>
          <strong>Branford:</strong>
          ${counts.branford}
        </li>

        <li>
          <strong>Hamden:</strong>
          ${counts.Hamden}
        </li>

        <li>
          <strong>New Haven:</strong>
          ${counts['New Haven']}
        </li>

        <li>
          <strong>New Milford:</strong>
          ${counts['New Milford']}
        </li>

        <li>
          <strong>Stratford:</strong>
          ${counts.stratford}
        </li>
      </ul>

      <p>
        ${applicationUrl}
          Open Application
        </a>
      </p>

      <p
        style="
          margin-top:24px;
          color:#64748b;
          font-size:13px;
        "
      >
        Sent automatically from the Delaney App.
      </p>
    </div>
  `;

  const emailResult =
    await sendEmail({
      to:
        recipient,

      subject,

      text,

      html
    });

  console.log(
    `[next-month-email] Sent summary ` +
    `for ${nextMonth} to ${recipient}.`
  );

  return {
    sent: true,
    emailId:
      emailResult?.id || ''
  };
}



function startNextMonthRequestsEmailJob() {
  // Cron day of week: 0 = Sunday, 1 = Monday ... 6 = Saturday (default 3 = Wednesday)
  const scheduledDay = process.env.NEXT_MONTH_REQUESTS_DAY || '3';

  // Run at 9:00 AM Eastern on the selected day of week
  const cronExpression = `0 9 * * ${scheduledDay}`;

  cron.schedule(
    cronExpression,
    async () => {
      try {
        await sendNextMonthRequestsSummaryEmail();
      } catch (err) {
        console.error('[next-month-email] Failed to send scheduled summary:', err);
      }
    },
    {
      timezone: 'America/New_York'
    }
  );

  console.log(`[next-month-email] Weekly summary job scheduled with cron: ${cronExpression} (America/New_York)`);
}


// ------------------------
// WEEKLY DATABASE BACKUP EMAIL
// ------------------------
//
// Emails a .zip of the whole database (minus passwords and login secrets, see
// lib/backup.js) to BACKUP_EMAIL_TO once a week. Render's free tier sleeps,
// so instead of a fixed time it checks every hour and at startup, and sends
// whenever the last backup is 7+ days old. Restore: scripts/restore-backup.js.
// Set BACKUP_EMAIL_TO to an empty value to turn it off.

const BACKUP_EVERY_MS = 7 * 24 * 60 * 60 * 1000
// After a failed attempt, wait an hour before trying again
const BACKUP_RETRY_MS = 60 * 60 * 1000
// Brevo refuses larger emails; leave room for base64 growth
const BACKUP_MAX_BYTES = 7 * 1024 * 1024

const backupRecipient = () =>
  process.env.BACKUP_EMAIL_TO ?? 'zzipkis@delaneyliquors.com'

const backupBytes = bytes =>
  bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

async function sendWeeklyBackupIfDue() {
  const recipient = String(backupRecipient()).trim()
  if (!recipient || mongoose.connection.readyState !== 1) return

  // Claim this run atomically, so a restart mid-send can't email twice
  const now = new Date()
  const log = mongoose.connection.db.collection('backuplogs')
  await log.updateOne({ _id: 'weekly-email' }, { $setOnInsert: { lastSentAt: null, lastAttemptAt: null } }, { upsert: true })
  const claimed = await log.findOneAndUpdate(
    {
      _id: 'weekly-email',
      $and: [
        { $or: [{ lastSentAt: null }, { lastSentAt: { $lte: new Date(now - BACKUP_EVERY_MS) } }] },
        { $or: [{ lastAttemptAt: null }, { lastAttemptAt: { $lte: new Date(now - BACKUP_RETRY_MS) } }] }
      ]
    },
    { $set: { lastAttemptAt: now } }
  )
  if (!claimed) return

  try {
    const { zip, counts } = await buildBackup(mongoose.connection.db)
    const day = storeToday()
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
    const lines = Object.entries(counts).map(([name, n]) => `  ${name}: ${n}`)

    if (zip.length > BACKUP_MAX_BYTES) {
      await sendEmail({
        to: recipient,
        subject: `Weekly backup FAILED: too large to email (${day})`,
        text: [
          `The database backup is ${backupBytes(zip.length)}, over the ${backupBytes(BACKUP_MAX_BYTES)} email limit, so it was not attached.`,
          '',
          `Download it instead while signed in as an admin: ${getAppBaseUrl()}/admin/backup.zip`,
          '',
          ...lines
        ].join('\n')
      })
    } else {
      await sendEmail({
        to: recipient,
        subject: `Weekly backup ${day} (${backupBytes(zip.length)})`,
        text: [
          `Attached is this week's backup of the Delaney app database: ${total} records.`,
          '',
          ...lines,
          '',
          'Passwords and login secrets are left out. To restore:',
          '  node scripts/restore-backup.js <the .zip> <MongoDB URI>',
          '(after a restore, people sign in with "Forgot password").',
          '',
          'Keep this file private: it holds employee names, emails and schedules.'
        ].join('\n'),
        attachments: [{ name: `delaney-backup-${day}.zip`, content: zip.toString('base64') }]
      })
    }

    await log.updateOne({ _id: 'weekly-email' }, { $set: { lastSentAt: now, lastSize: zip.length } })
    console.log(`[backup] Sent weekly backup (${backupBytes(zip.length)}) to ${recipient}`)
  } catch (err) {
    console.error('[backup] Weekly backup email failed; will retry in an hour:', err)
  }
}

function startWeeklyBackupJob() {
  cron.schedule('17 * * * *', () => sendWeeklyBackupIfDue().catch(err =>
    console.error('[backup] check failed:', err)), { timezone: 'America/New_York' })

  // Monday 9:15 AM: each store's previous week review as a PDF. The hourly
  // check sends it later if the server was asleep at 9:15.
  cron.schedule('15 9 * * 1', () => sendPreviousWeekPdfsIfDue().catch(err =>
    console.error('[previous-week-pdf] send failed:', err)), { timezone: 'America/New_York' })
  cron.schedule('21 * * * *', () => sendPreviousWeekPdfsIfDue().catch(err =>
    console.error('[previous-week-pdf] check failed:', err)), { timezone: 'America/New_York' })

  // Friday 11:00 AM: next week's schedule emails. The hourly check sends
  // them later if the server was asleep, and sends stores approved later
  cron.schedule('0 11 * * 5', () => sendScheduleEmailsIfDue().catch(err =>
    console.error('[schedule-emails] send failed:', err)), { timezone: 'America/New_York' })
  cron.schedule('27 * * * *', () => sendScheduleEmailsIfDue().catch(err =>
    console.error('[schedule-emails] check failed:', err)), { timezone: 'America/New_York' })

  // 7:00 PM daily: approved schedules not yet sent to Paychex. The hourly
  // check sends it later that evening if the server was asleep at 7
  cron.schedule('0 19 * * *', () => sendPaychexReminderIfDue().catch(err =>
    console.error('[paychex-reminder] send failed:', err)), { timezone: 'America/New_York' })
  // Hourly: later that evening if asleep at 7, or the next time the server
  // is awake if it slept through the whole evening
  cron.schedule('33 * * * *', () => sendPaychexReminderIfDue().catch(err =>
    console.error('[paychex-reminder] check failed:', err)), { timezone: 'America/New_York' })

  // Daily: delete sent-to-Paychex records older than a month, even in weeks
  // when nothing is sent
  cron.schedule('42 3 * * *', () => purgeOldPaychexSends().catch(err =>
    console.error('[paychex] old sent-shift cleanup failed:', err)), { timezone: 'America/New_York' })
}

// ------------------------
// MONDAY PREVIOUS WEEK REVIEW EMAIL
// ------------------------
//
// Monday 9:15 AM (store time): one email to PREVIOUS_WEEK_PDF_TO (comma-
// separated; default tech@delaneyliquors.com) with each store's Previous
// Week review as a one-page PDF (lib/previousWeekReport.js). Render's free
// tier sleeps, so it's also checked at startup and every hour: it goes out
// the first time the server is awake on or after Monday 9:15, once a week.
// Stores that haven't uploaded last week yet are listed instead of
// attached. Set PREVIOUS_WEEK_PDF_TO to an empty value to turn it off.

const PREVIOUS_WEEK_PDF_SEND_MINUTES = 9 * 60 + 15
const PREVIOUS_WEEK_PDF_RETRY_MS = 60 * 60 * 1000

const previousWeekPdfRecipients = () =>
  String(process.env.PREVIOUS_WEEK_PDF_TO ?? 'tech@delaneyliquors.com')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)

// Minutes since midnight, store time
function storeMinutesNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STORE_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date())
  const value = type => Number(parts.find(part => part.type === type).value)
  return value('hour') * 60 + value('minute')
}

// One store's review: { report, pdf } (pdf is null with no uploaded week)
async function previousWeekReviewPdf(store) {
  const settings = await ScheduleSettings.findOne({ store }).lean()
  const previousMonday = settings && settings.previousWeekStart
    ? mondayOf(new Date(settings.previousWeekStart).toISOString().slice(0, 10))
    : ''

  const [sickDays, salariedLinks, budget] = await Promise.all([
    previousMonday ? sickDaysForWeek(store, previousMonday) : [],
    PaychexEmployeeLink.find({ store, salaried: true }).select('employeeNumber').lean(),
    HoursBudget.findOne({ store }).lean()
  ])

  const report = buildPreviousWeekReport({
    settings: settings || {},
    hasCashiers: Boolean(SCHEDULE_STORES[store] && SCHEDULE_STORES[store].hasCashiers),
    sickDays,
    salariedNumbers: new Set(salariedLinks.map(link => link.employeeNumber)),
    hoursBudget: hoursBudgetView(budget)
  })

  return { report, pdf: report.weekStart ? await renderPreviousWeekPdf(store, report) : null }
}

async function sendPreviousWeekPdfsIfDue() {
  const recipients = previousWeekPdfRecipients()
  if (!recipients.length || mongoose.connection.readyState !== 1) return

  const today = storeToday()
  const thisMonday = mondayOf(today)
  if (today === thisMonday && storeMinutesNow() < PREVIOUS_WEEK_PDF_SEND_MINUTES) return

  // Claim this week's send atomically, so two checks can't both email
  const now = new Date()
  const log = mongoose.connection.db.collection('backuplogs')
  await log.updateOne(
    { _id: 'previous-week-pdf' },
    { $setOnInsert: { lastSentFor: null, lastAttemptAt: null } },
    { upsert: true }
  )
  const claimed = await log.findOneAndUpdate(
    {
      _id: 'previous-week-pdf',
      lastSentFor: { $ne: thisMonday },
      $or: [{ lastAttemptAt: null }, { lastAttemptAt: { $lte: new Date(now - PREVIOUS_WEEK_PDF_RETRY_MS) } }]
    },
    { $set: { lastAttemptAt: now } }
  )
  if (!claimed) return

  const lastWeek = addDaysYmd(thisMonday, -7)
  const attachments = []
  const notIncluded = []

  for (const store of STORE_LIST) {
    try {
      const { report, pdf } = await previousWeekReviewPdf(store)
      if (!pdf) {
        notIncluded.push(`${store}: no previous week has been uploaded`)
      } else if (report.weekStart !== lastWeek) {
        notIncluded.push(`${store}: last week isn't uploaded yet (latest is the week of ${weekRangeText(report.weekStart)})`)
      } else {
        attachments.push({
          name: `${store} previous week review ${lastWeek}.pdf`,
          content: pdf.toString('base64')
        })
      }
    } catch (err) {
      console.error(`[previous-week-pdf] ${store} failed:`, err)
      notIncluded.push(`${store}: the review could not be created`)
    }
  }

  const range = weekRangeText(lastWeek)
  const text = [
    attachments.length
      ? `Attached are the previous week reviews for the week of ${range}: ${attachments.length} store${attachments.length === 1 ? '' : 's'}.`
      : `No previous week reviews to attach for the week of ${range}.`,
    ...(notIncluded.length ? ['', 'Not included:', ...notIncluded.map(line => `  ${line}`)] : []),
    '',
    `Each store's full review: ${getAppBaseUrl()}`
  ].join('\n')

  await sendEmail({
    to: recipients,
    subject: `Previous week reviews: week of ${range}`,
    text,
    html: text.split('\n').map(line => line ? `<p style="margin:0">${escapeHtml(line)}</p>` : '<br>').join(''),
    attachments
  })

  await log.updateOne({ _id: 'previous-week-pdf' }, { $set: { lastSentFor: thisMonday, lastSentAt: new Date() } })
  console.log('[previous-week-pdf] sent:', { week: lastWeek, attached: attachments.length, notIncluded: notIncluded.length })
}

// ------------------------
// WEDNESDAY SCHEDULE EMAILS (one email to tech@, split by Power Automate)
// ------------------------
//
// Friday 11:00 AM (store time): one email to SCHEDULE_EMAILS_TO (comma-
// separated; default tech@delaneyliquors.com) with next week's approved
// schedule for every person who has shifts and an account email, each as a
// finished email (subject, text, HTML, "Yes" link and schedule link). The
// body lists them line by line between "===== EMAIL n =====" markers, and
// the attached schedule-emails.txt holds the same as JSON for Power
// Automate's "Parse JSON". Both carry USER_EMAIL_RELAY_KEY so the flow can
// tell these apart from anything else; nothing is sent without that key.
//
// Render's free tier sleeps, so it's also checked at startup and hourly:
// the first check on or after Friday 11:00 sends every store whose next
// week is approved, and lists the rest. A store approved later in the week
// (through Sunday) goes out in its own email at the next hourly check. Each
// store goes out once per week; a change approved after that isn't re-sent.
// Set SCHEDULE_EMAILS_TO to an empty value to turn it off.

const SCHEDULE_EMAILS_SEND_DAY = 4 // days after Monday: Friday
const SCHEDULE_EMAILS_SEND_MINUTES = 11 * 60

const scheduleEmailRecipients = () =>
  String(process.env.SCHEDULE_EMAILS_TO ?? 'tech@delaneyliquors.com')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)

// Builds and sends the email for one week. stores: which stores to include
// (approved ones only); listMissing: also list stores not included.
async function sendScheduleEmails(weekStart, { stores = STORE_LIST, listMissing = true } = {}) {
  const recipients = scheduleEmailRecipients()
  const relayKey = String(process.env.USER_EMAIL_RELAY_KEY || '').trim()
  if (!recipients.length) throw new Error('SCHEDULE_EMAILS_TO is empty, so schedule emails are turned off.')
  if (!relayKey) throw new Error('USER_EMAIL_RELAY_KEY is not set, so the email could not be verified by Power Automate.')

  const docs = await PostedSchedule.find({
    store: { $in: stores },
    weekStart,
    'approved.approvedAt': { $exists: true }
  })
    .select('store weekStart approved.snapshot.groups approved.approvedAt pending.submittedAt')
    .lean()
  const byStore = new Map(docs.map(doc => [doc.store, doc]))

  const notPosted = listMissing
    ? STORE_LIST.filter(store => !byStore.has(store)).map(store => ({
        store,
        note: 'next week isn\'t approved yet; it will be sent when it is (through Sunday)'
      }))
    : []

  const users = await User.find({ accessStatus: 'approved', email: { $exists: true, $ne: '' } })
    .select('name email stores rosterLinks')
    .lean()

  const baseUrl = getAppBaseUrl()
  const included = STORE_LIST.filter(store => byStore.has(store))
  const tasksByStore = new Map(await Promise.all(included.map(async store =>
    [store, await loadWeekTasks(store, weekStart, byStore.get(store).approved.approvedAt)])))
  const built = scheduleEmails.buildScheduleEmail({
    weekStart,
    stores: included.map(store => ({
      store,
      snapshot: byStore.get(store).approved.snapshot,
      scheduleLink: `${baseUrl}${STORE_PAGES[store].employeePath}?week=${weekStart}`,
      tasks: tasksByStore.get(store)
    })),
    notPosted,
    users,
    baseUrl,
    secret: replySecret(),
    relayKey
  })

  await sendEmail({
    to: recipients,
    subject: built.subject,
    text: built.text,
    html: built.html,
    attachments: [built.attachment]
  })

  console.log('[schedule-emails] sent:', {
    week: weekStart,
    stores: [...byStore.keys()],
    emails: built.emails.length,
    noEmail: built.noEmail.length
  })
  return { stores: [...byStore.keys()], emails: built.emails.length, noEmail: built.noEmail.length }
}

async function sendScheduleEmailsIfDue() {
  if (!scheduleEmailRecipients().length || mongoose.connection.readyState !== 1) return
  if (!String(process.env.USER_EMAIL_RELAY_KEY || '').trim()) return

  const today = storeToday()
  const thisMonday = mondayOf(today)
  const dayIndex = SCHEDULE_DAY_KEYS.findIndex((_, index) => addDaysYmd(thisMonday, index) === today)
  if (dayIndex < SCHEDULE_EMAILS_SEND_DAY) return
  if (dayIndex === SCHEDULE_EMAILS_SEND_DAY && storeMinutesNow() < SCHEDULE_EMAILS_SEND_MINUTES) return

  const weekStart = addDaysYmd(thisMonday, 7)
  const log = mongoose.connection.db.collection('backuplogs')
  const claimId = suffix => `schedule-emails:${weekStart}:${suffix}`

  // Claim each store (and the week's first email) atomically, so two checks
  // can't both send it: inserting an _id that already exists fails
  const tryClaim = async suffix => {
    try {
      await log.insertOne({ _id: claimId(suffix), kind: 'schedule-emails', weekStart, claimedAt: new Date() })
      return true
    } catch (err) {
      if (err && err.code === 11000) return false
      throw err
    }
  }

  const approvedStores = (await PostedSchedule.find({
    weekStart,
    'approved.approvedAt': { $exists: true }
  }).select('store').lean()).map(doc => doc.store).filter(store => STORE_LIST.includes(store))

  const claimed = []
  for (const store of approvedStores) {
    if (await tryClaim(store)) claimed.push(store)
  }
  const first = await tryClaim('first')
  if (!claimed.length && !first) return

  try {
    // The first email lists every store; later ones only the newly approved
    await sendScheduleEmails(weekStart, { stores: claimed, listMissing: first })
  } catch (err) {
    // Release the claims so the next hourly check tries again
    await log.deleteMany({ _id: { $in: [...claimed, ...(first ? ['first'] : [])].map(claimId) } })
    throw err
  }

  // Old claims aren't needed once their week is over
  await log.deleteMany({ kind: 'schedule-emails', weekStart: { $lt: addDaysYmd(thisMonday, -14) } })
}

// ------------------------
// 7 PM "NOT SENT TO PAYCHEX" REMINDER
// ------------------------
//
// Each evening at 7:00 PM (store time): an email to PAYCHEX_REMINDER_TO
// (default tech@) for each approved schedule (this week and later) with no
// Paychex send recorded since its latest approval. One email per schedule,
// with the store and dates in the subject:
//   "New"     - nothing from that week was ever sent to Paychex
//   "Revised" - an earlier version was sent, then a change was approved
// Render may be asleep at 7, so the server also checks hourly and when it
// starts: later that evening, or, if it slept through the whole evening,
// the next time it's awake (only for schedules that were already waiting
// at 7 PM). Each schedule at most once a day. Set PAYCHEX_REMINDER_TO
// empty to turn it off.

const PAYCHEX_REMINDER_MINUTES = 19 * 60

const paychexReminderRecipients = () =>
  String(process.env.PAYCHEX_REMINDER_TO ?? 'tech@delaneyliquors.com')
    .split(',').map(email => email.trim()).filter(Boolean)

async function unsentApprovedWeeks() {
  const currentMonday = mondayOf(storeToday())
  const docs = await PostedSchedule.find({
    weekStart: { $gte: currentMonday },
    'approved.approvedAt': { $exists: true }
  })
    .select('store weekStart approved.approvedAt approved.approvedBy paychexSync.sentAt')
    .sort({ weekStart: 1, store: 1 })
    .lean()

  const waiting = []
  for (const doc of docs) {
    const approvedAt = new Date(doc.approved.approvedAt)
    const sentAt = doc.paychexSync && doc.paychexSync.sentAt ? new Date(doc.paychexSync.sentAt) : null
    if (sentAt && sentAt >= approvedAt) continue

    // Sent before (a run summary, or shifts logged by a run that stopped
    // before saving one): this approval is a revision
    const revised = Boolean(sentAt) ||
      Boolean(await PaychexSentShift.exists({ store: doc.store, weekStart: doc.weekStart }))

    waiting.push({
      store: doc.store,
      weekStart: doc.weekStart,
      range: weekRangeText(doc.weekStart),
      kind: revised ? 'Revised' : 'New',
      approvedAt,
      approvedBy: (doc.approved.approvedBy && doc.approved.approvedBy.name) || '',
      lastSentAt: sentAt
    })
  }
  return waiting
}

const reminderDateTime = date => date.toLocaleString('en-US', {
  timeZone: STORE_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
})

// One email for one schedule
async function sendPaychexReminder(week, recipients, { subjectPrefix = '' } = {}) {
  const link = `${getAppBaseUrl()}/posted-schedules`
  const subject = `${subjectPrefix}${week.kind} schedule not sent to Paychex: ${week.store}, ${week.range}`

  const lines = [
    ['Store', week.store],
    ['Dates', week.range],
    ['Schedule', week.kind === 'Revised'
      ? 'Revised: an earlier version was sent to Paychex, then a change was approved'
      : 'New: nothing for this week has been sent to Paychex yet'],
    ['Approved', reminderDateTime(week.approvedAt) + (week.approvedBy ? ` by ${week.approvedBy}` : '')],
    ...(week.lastSentAt ? [['Last sent to Paychex', reminderDateTime(week.lastSentAt)]] : [])
  ]

  const text = [
    ...lines.map(([label, value]) => `${label}: ${value}`),
    '',
    `Send it from Paychex with the Delaney → Paychex button. Posted Schedules: ${link}`,
    '',
    'Sent automatically from the Delaney App.'
  ].join('\n')

  const html = `
    <div style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.5;">
      <table style="border-collapse:collapse;">
        ${lines.map(([label, value]) => `
          <tr>
            <td style="padding:2px 12px 2px 0;color:#64748b;">${escapeHtml(label)}</td>
            <td style="padding:2px 0;"><strong>${escapeHtml(value)}</strong></td>
          </tr>`).join('')}
      </table>
      <p>Send it from Paychex with the Delaney &rarr; Paychex button.
        <a href="${escapeHtml(link)}">Open Posted Schedules</a></p>
      <p style="margin-top:24px;color:#64748b;font-size:13px;">Sent automatically from the Delaney App.</p>
    </div>`

  for (const to of recipients) {
    await sendEmail({ to, subject, text, html })
  }
}

async function sendPaychexReminderIfDue() {
  const recipients = paychexReminderRecipients()
  if (!recipients.length || mongoose.connection.readyState !== 1) return

  const today = storeToday()

  // From 7 PM: everything waiting. Earlier in the day: only schedules that
  // were already waiting at 7 PM yesterday, i.e. last evening's email was
  // missed because the server was asleep all evening
  const afterSeven = storeMinutesNow() >= PAYCHEX_REMINDER_MINUTES
  const lastSeven = `${afterSeven ? today : addDaysYmd(today, -1)} 19:00`
  const storeStamp = date => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: STORE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(part => [part.type, part.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
  }

  const waiting = (await unsentApprovedWeeks())
    .filter(week => afterSeven || storeStamp(week.approvedAt) < lastSeven)
  if (!waiting.length) return
  const log = mongoose.connection.db.collection('backuplogs')

  for (const week of waiting) {
    // Each schedule once a day: inserting the same _id again fails
    const claimId = `paychex-reminder:${today}:${week.store}:${week.weekStart}`
    try {
      await log.insertOne({ _id: claimId, kind: 'paychex-reminder', day: today, claimedAt: new Date() })
    } catch (err) {
      if (err && err.code === 11000) continue
      throw err
    }

    try {
      await sendPaychexReminder(week, recipients)
      console.log(`[paychex-reminder] ${week.kind} ${week.store} ${week.weekStart}: emailed ${recipients.join(', ')}.`)
    } catch (err) {
      // Release the claim so the next hourly check tries again
      await log.deleteOne({ _id: claimId })
      console.error(`[paychex-reminder] ${week.store} ${week.weekStart} email failed:`, err)
    }
  }

  await log.deleteMany({ kind: 'paychex-reminder', day: { $lt: addDaysYmd(today, -14) } })
}

// Admins: what tonight's reminder would list.
//   ?send=1  resends the real emails now (the nightly Paychex script acts
//            on them), without affecting tonight's
//   ?test=1  "[TEST]" copies plus a sample of the other kind (New or
//            Revised). The nightly script acts on these too, so only use it
//            when that's fine.
app.get('/admin/paychex-reminder', ...adminPage, async (req, res) => {
  try {
    const waiting = await unsentApprovedWeeks()
    const sent = []
    const test = req.query.test === '1'
    if ((req.query.send === '1' || test) && waiting.length) {
      const recipients = paychexReminderRecipients()
      for (const week of waiting) {
        await sendPaychexReminder(week, recipients, { subjectPrefix: test ? '[TEST] ' : '' })
        sent.push(`${week.kind} ${week.store} ${week.weekStart}`)
      }
      const sample = waiting[waiting.length - 1]
      for (const kind of test ? ['New', 'Revised'] : []) {
        if (waiting.some(week => week.kind === kind)) continue
        await sendPaychexReminder(
          { ...sample, kind, lastSentAt: kind === 'New' ? null : (sample.lastSentAt || sample.approvedAt) },
          recipients,
          { subjectPrefix: `[TEST - sample ${kind}] ` }
        )
        sent.push(`sample ${kind}`)
      }
    }
    return res.json({
      recipients: paychexReminderRecipients(),
      sent,
      waiting
    })
  } catch (err) {
    console.error('Paychex reminder check error:', err)
    return res.status(500).json({ error: err.message || 'The check failed.' })
  }
})

// Admins: send the email now (a test or a resend), without affecting the
// Friday send. ?week=YYYY-MM-DD (a Monday; default next week)
app.get('/admin/send-schedule-emails', ...adminPage, async (req, res) => {
  try {
    const requested = String(req.query.week || '')
    const weekStart = isMonday(requested) ? requested : addDaysYmd(mondayOf(storeToday()), 7)
    const result = await sendScheduleEmails(weekStart)
    return res.send(
      `Sent the schedule email for the week of ${escapeHtml(weekRangeText(weekStart))} to ` +
      `${escapeHtml(scheduleEmailRecipients().join(', '))}: ${result.emails} employee email(s) from ` +
      `${escapeHtml(result.stores.join(', ') || 'no stores')}, ${result.noEmail} without an email on file.`
    )
  } catch (err) {
    console.error('Schedule emails send error:', err)
    return res.status(500).send(escapeHtml(err.message || 'The schedule email could not be sent.'))
  }
})

// The same PDF for one store, for admins (to check it or send by hand)
app.get('/admin/previous-week-review.pdf', ...adminPage, async (req, res) => {
  try {
    const store = getCanonicalStoreName(req.query.store)
    if (!store) return res.status(400).send('Choose a store, e.g. ?store=Branford')

    const { report, pdf } = await previousWeekReviewPdf(store)
    if (!pdf) return res.status(404).send(`${store} has no previous week uploaded.`)

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${store} previous week review ${report.weekStart}.pdf"`,
      'Cache-Control': 'no-store'
    })
    return res.send(pdf)
  } catch (err) {
    console.error('Previous week review PDF error:', err)
    return res.status(500).send('The PDF could not be created.')
  }
})

// The same backup as a download, for admins
app.get('/admin/backup.zip', ...adminPage, async (req, res) => {
  try {
    const { zip } = await buildBackup(mongoose.connection.db)
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="delaney-backup-${storeToday()}.zip"`,
      'Cache-Control': 'no-store'
    })
    return res.send(zip)
  } catch (err) {
    console.error('Backup download error:', err)
    return res.status(500).send('The backup could not be made.')
  }
})

app.get('/admin/test-next-month-email', ...adminPage, async (req, res) => {
  try {
    await sendNextMonthRequestsSummaryEmail();
    res.send('Next month pending requests summary email sent (if pending requests existed).');
  } catch (err) {
    console.error(err);
    res.status(500).send('Failed to send summary email.');
  }
});


app.get(
  '/forgot-password',
  requireGuest,
  (req, res) => {
    return res.render(
      'forgot-password.ejs',
      {
        success: false,
        error: null
      }
    );
  }
);

app.post(
  '/forgot-password',
  requireGuest,
  async (req, res) => {
    const genericSuccessMessage =
      'If that email address is registered, ' +
      'a password reset link was sent. ' +
      'Reset emails can be sent once per hour.';

    try {
      const email =
        String(
          req.body.email || ''
        )
          .trim()
          .toLowerCase();

      const user =
        email
          ? await User.findOne({
              email
            })
          : null;

      /*
       * Never reveal whether an account exists.
       */
      if (!user) {
        return res.render(
          'forgot-password.ejs',
          {
            success: true,
            error: null,
            message:
              genericSuccessMessage
          }
        );
      }

      /*
       * One reset email per account per hour. Claimed
       * atomically so simultaneous requests can't both send.
       * The response stays generic so it doesn't reveal
       * whether the account exists or was rate limited.
       */
      const previousResetEmailAt =
        user.lastResetEmailAt || null;

      const claimed =
        await User.findOneAndUpdate(
          {
            _id: user._id,
            $or: [
              { lastResetEmailAt: null },
              {
                lastResetEmailAt: {
                  $lte: new Date(
                    Date.now() -
                    RESET_EMAIL_INTERVAL_MS
                  )
                }
              }
            ]
          },
          {
            $set: {
              lastResetEmailAt: new Date()
            }
          }
        );

      if (!claimed) {
        console.log(
          'Password reset email rate limited:',
          user.email
        );

        return res.render(
          'forgot-password.ejs',
          {
            success: true,
            error: null,
            message:
              genericSuccessMessage
          }
        );
      }

      /*
       * Always create a fresh token. This invalidates
       * any previously issued reset link.
       */
      const token =
        crypto
          .randomBytes(32)
          .toString('hex');

      // Only a SHA-256 hash is stored, like email verification tokens, so
      // a copy of the database can't be used to reset passwords
      user.resetToken =
        hashToken(token);

      user.resetTokenExpiry =
        new Date(
          Date.now() +
          60 * 60 * 1000
        );

      await user.save();

      /*
       * Local:
       * http://localhost:3301/reset-password/token
       *
       * Render:
       * https://floor-space-requests-app.onrender.com/
       * reset-password/token
       */
      // Built from APP_BASE_URL, not the request's Host header, so a forged
      // Host can't point the emailed link at another site
      const resetLink =
        `${getAppBaseUrl()}` +
        `/reset-password/` +
        `${encodeURIComponent(token)}`;

      const subject =
        'Reset your password';

      const text = [
        'A password reset was requested for your account.',
        '',
        'Use this link to reset your password:',
        resetLink,
        '',
        'This link expires in one hour.',
        '',
        'If you did not request this reset, ' +
          'you can ignore this message.'
      ].join('\n');

      const html = `
        <div
          style="
            max-width:600px;
            margin:0 auto;
            padding:24px;
            font-family:Arial,Helvetica,sans-serif;
            color:#172033;
          "
        >
          <h2 style="color:#17365d;">
            Reset your password
          </h2>

          <p>
            A password reset was requested
            for your account.
          </p>

          <p style="margin:28px 0;">
            <a
              href="${escapeHtml(resetLink)}"
              style="
                display:inline-block;
                padding:12px 20px;
                border-radius:8px;
                background:#17365d;
                color:#ffffff;
                font-weight:700;
                text-decoration:none;
              "
            >
              Reset Password
            </a>
          </p>

          <p>
            This link expires in one hour.
          </p>

          <p
            style="
              color:#64748b;
              font-size:13px;
            "
          >
            If the button does not work,
            copy and paste this link into
            your browser:
          </p>

          <p
            style="
              overflow-wrap:anywhere;
              color:#2f5597;
              font-size:13px;
            "
          >
            ${resetLink}
          </p>

          <p
            style="
              margin-top:24px;
              color:#64748b;
              font-size:13px;
            "
          >
            If you did not request this reset,
            you can ignore this message.
          </p>
        </div>
      `;

      try {
        await sendUserEmail({
          to:
            user.email,

          name:
            user.name,

          type:
            'password-reset',

          link:
            resetLink,

          subject,

          text,

          html
        });
      } catch (emailError) {
        /*
         * If email delivery fails, remove the unusable
         * token from the database.
         */
        user.resetToken =
          undefined;

        user.resetTokenExpiry =
          undefined;

        // Nothing was delivered, so let them retry now
        user.lastResetEmailAt =
          previousResetEmailAt || undefined;

        await user.save();

        throw emailError;
      }

      return res.render(
        'forgot-password.ejs',
        {
          success: true,
          error: null,
          message:
            genericSuccessMessage
        }
      );
    } catch (err) {
      console.error(
        'Forgot password error:',
        err
      );

      return res.status(500).render(
        'forgot-password.ejs',
        {
          success: false,
          error:
            'The reset email could not be sent. ' +
            'Please try again.'
        }
      );
    }
  }
);
``




app.get('/reset-password/:token', async (req, res) => {
  //console.log("TOKEN FROM URL:", req.params.token);

  const user = await User.findOne({
    resetToken: hashToken(req.params.token)
  });

  //console.log("FOUND USER:", user);

  //if (user) {
    //console.log("EXPIRY IN DB:", user.resetTokenExpiry);
    //console.log("CURRENT TIME:", new Date());
  //}

  if (!user || user.resetTokenExpiry <= new Date()) {
    return res.send("Invalid or expired link");
  }

  res.render('reset-password.ejs', { token: req.params.token, error: null });
});





app.post('/reset-password/:token', async (req, res) => {
  const { password, confirmPassword } = req.body;

  if (password !== confirmPassword) {
    return res.render('reset-password.ejs', {
      token: req.params.token,
      error: "Passwords do not match"
    });
  }

  const weakPassword = passwordProblem(password)
  if (weakPassword) {
    return res.render('reset-password.ejs', {
      token: req.params.token,
      error: weakPassword
    });
  }

  const user = await User.findOne({
    resetToken: hashToken(req.params.token),
    resetTokenExpiry: { $gt: new Date() }
  });

  if (!user) {
    return res.send("Invalid or expired link");
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  user.password = hashedPassword;
  user.resetToken = undefined;
  user.resetTokenExpiry = undefined;

  // Proving control of the email unlocks the account
  user.failedLoginAttempts = 0;
  user.lockoutUntil = undefined;

  // Log out every session from before the reset
  user.tokenVersion = (user.tokenVersion || 0) + 1;

  // The reset link arrived by email, which proves ownership too
  user.emailVerified = true;
  user.emailVerifyTokenHash = undefined;
  user.emailVerifyExpiry = undefined;

  await user.save();

  return res.redirect('/login');
});



app.get('/class', ...adminPage, (req, res) => {
  res.render('MylesJamesClass.ejs', {
    user: req.user
  });
});


app.post('/class', ...adminPage, async (req, res) => {
  try {
    const response = await fetch("https://script.google.com/macros/s/AKfycbxh9CnrerqjfoylKGkAIUUmpyvNWdCjEJxWCAlV-ohEt7LUEmMBLMLMD08jeh-SLvqx/exec", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(req.body)
    });

    res.json({ success: true });

  } catch (err) {
    console.error(err);
    res.json({ success: false });
  }
});

app.get('/Hamdenmap', ...adminPage, (req, res) => {
  res.render('Hamdensorter.ejs', {
    user: req.user
  });
});


app.post(
  '/api/schedule-settings',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const {
        store,
        managers,
        associates,
        cashiers = [],
        buildEmployeeIdentifiers = {},
        approvedOvertimeHours = {},
        availability = {}
      } = req.body;

      const cleanStore =
        getCanonicalStoreName(store);

      if (!cleanStore) {
        return res.status(400).json({
          success: false,
          error:
            'A valid store is required.'
        });
      }

      if (!Array.isArray(managers)) {
        return res.status(400).json({
          success: false,
          error:
            'managers must be an array.'
        });
      }

      if (!Array.isArray(associates)) {
        return res.status(400).json({
          success: false,
          error:
            'associates must be an array.'
        });
      }

      if (!Array.isArray(cashiers)) {
        return res.status(400).json({
          success: false,
          error:
            'cashiers must be an array.'
        });
      }

      if (
        !buildEmployeeIdentifiers ||
        typeof buildEmployeeIdentifiers !==
          'object' ||
        Array.isArray(
          buildEmployeeIdentifiers
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'buildEmployeeIdentifiers must be an object.'
        });
      }

      if (
        !approvedOvertimeHours ||
        typeof approvedOvertimeHours !==
          'object' ||
        Array.isArray(
          approvedOvertimeHours
        )
      ) {
        return res.status(400).json({
          success: false,
          error:
            'approvedOvertimeHours must be an object.'
        });
      }

      if (
        !availability ||
        typeof availability !== 'object' ||
        Array.isArray(availability)
      ) {
        return res.status(400).json({
          success: false,
          error:
            'availability must be an object.'
        });
      }

      const cleanManagers = [
        ...new Set(
          managers
            .map(name =>
              String(name || '').trim()
            )
            .filter(Boolean)
        )
      ];

      const cleanAssociates = [
        ...new Set(
          associates
            .map(name =>
              String(name || '').trim()
            )
            .filter(Boolean)
        )
      ];

      const cleanCashiers = [
        ...new Set(
          cashiers
            .map(name =>
              String(name || '').trim()
            )
            .filter(Boolean)
        )
      ];

      /*
       * Prevent the same employee name from appearing
       * in more than one role.
       */
      const roleByNormalizedName =
        new Map();

      const roleDuplicates = [];

      const employeeGroups = [
        {
          role: 'manager',
          names: cleanManagers
        },
        {
          role: 'associate',
          names: cleanAssociates
        },
        {
          role: 'cashier',
          names: cleanCashiers
        }
      ];

      for (const group of employeeGroups) {
        for (const name of group.names) {
          const normalizedName =
            name.toLowerCase();

          if (
            roleByNormalizedName.has(
              normalizedName
            )
          ) {
            roleDuplicates.push(name);
          } else {
            roleByNormalizedName.set(
              normalizedName,
              group.role
            );
          }
        }
      }

      if (roleDuplicates.length > 0) {
        return res.status(400).json({
          success: false,
          error:
            'An employee cannot appear in more ' +
            'than one role: ' +
            [
              ...new Set(roleDuplicates)
            ].join(', ')
        });
      }

      const validEmployees = [
        ...cleanManagers,
        ...cleanAssociates,
        ...cleanCashiers
      ];

      const cleanAvailability = {};

      const cleanBuildEmployeeIdentifiers =
        {};

      /*
       * Approved overtime is stored by employee number:
       *
       * {
       *   "243": 3,
       *   "191": 0,
       *   "184": 2.5
       * }
       */
      const cleanApprovedOvertimeHours = {};

      const employeeNameByNumber =
        new Map();

      for (const employee of validEmployees) {
        cleanAvailability[employee] =
          availability[employee] !== false;

        const employeeNumber =
          String(
            buildEmployeeIdentifiers[
              employee
            ] || ''
          ).trim();

        cleanBuildEmployeeIdentifiers[
          employee
        ] = employeeNumber;

        /*
         * Employees without an employee number cannot
         * have an overtime setting keyed by number.
         * Their frontend default remains zero.
         */
        if (!employeeNumber) {
          continue;
        }

        const normalizedEmployeeNumber =
          employeeNumber.toLowerCase();

        /*
         * Prevent two current employees from sharing
         * the same employee number.
         */
        if (
          employeeNameByNumber.has(
            normalizedEmployeeNumber
          )
        ) {
          return res.status(400).json({
            success: false,
            error:
              `Employee number ${employeeNumber} is ` +
              `assigned to both ` +
              `${employeeNameByNumber.get(
                normalizedEmployeeNumber
              )} and ${employee}.`
          });
        }

        employeeNameByNumber.set(
          normalizedEmployeeNumber,
          employee
        );

        const suppliedApprovedHours =
          Number(
            approvedOvertimeHours[
              employeeNumber
            ] ?? 0
          );

        if (
          !Number.isFinite(
            suppliedApprovedHours
          )
        ) {
          return res.status(400).json({
            success: false,
            error:
              `Approved overtime for ${employee} ` +
              `must be a valid number.`
          });
        }

        if (
          suppliedApprovedHours < 0 ||
          suppliedApprovedHours > 40
        ) {
          return res.status(400).json({
            success: false,
            error:
              `Approved overtime for ${employee} ` +
              `must be between 0 and 40 hours.`
          });
        }

        /*
         * Store a maximum of two decimal places.
         * A missing value is stored as zero.
         */
        cleanApprovedOvertimeHours[
          employeeNumber
        ] = Number(
          suppliedApprovedHours.toFixed(2)
        );
      }

      console.log(
        'Schedule settings request:',
        {
          store:
            cleanStore,

          managers:
            cleanManagers,

          associates:
            cleanAssociates,

          cashiers:
            cleanCashiers,

          buildEmployeeIdentifiers:
            cleanBuildEmployeeIdentifiers,

          approvedOvertimeHours:
            cleanApprovedOvertimeHours,

          availability:
            cleanAvailability
        }
      );

      const settings =
        await ScheduleSettings.findOneAndUpdate(
          {
            store:
              cleanStore
          },
          {
            $set: {
              managers:
                cleanManagers,

              associates:
                cleanAssociates,

              cashiers:
                cleanCashiers,

              buildEmployeeIdentifiers:
                cleanBuildEmployeeIdentifiers,

              approvedOvertimeHours:
                cleanApprovedOvertimeHours,

              availability:
                cleanAvailability
            }
          },
          {
            upsert:
              true,

            returnDocument: 'after',

            runValidators:
              true,

            setDefaultsOnInsert:
              true
          }
        ).lean();

      return res.json({
        success: true,

        message:
          'Schedule settings saved successfully.',

        settings
      });
    } catch (err) {
      console.error(
        'Schedule settings save error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Schedule settings could not be saved.'
      });
    }
  }
);

function cleanAttendancePeriod(period) {
  const source =
    period &&
    typeof period === 'object'
      ? period
      : {};

  return {
    absences: Math.max(
      0,
      Number(source.absences || 0)
    ),

    tardies: Math.max(
      0,
      Number(source.tardies || 0)
    ),

    leftEarly: Math.max(
      0,
      Number(source.leftEarly || 0)
    )
  };
}

app.post(
  '/api/attendance/upload',
  ...managerOrExcelUpload,
  async (req, res) => {
    try {
      const { attendance } = req.body;

      // Canonical store name, checked by requireStoreFromRequest
      const store = req.storeName;

      if (!store) {
        return res.status(400).json({
          success: false,
          error: 'Store is required.'
        });
      }

      if (
        !attendance ||
        typeof attendance !== 'object' ||
        Array.isArray(attendance)
      ) {
        return res.status(400).json({
          success: false,
          error: 'Attendance must be an object.'
        });
      }

      const cleanAttendance = {};

      for (
        const [
          suppliedEmployeeNumber,
          suppliedRecord
        ] of Object.entries(attendance)
      ) {
        const record =
          suppliedRecord &&
          typeof suppliedRecord === 'object'
            ? suppliedRecord
            : {};

        const employeeNumber = String(
          record.employeeNumber ||
          suppliedEmployeeNumber ||
          ''
        ).trim();

        const employeeName = String(
          record.employeeName ||
          record.name ||
          ''
        ).trim();

        if (!employeeNumber) {
          continue;
        }

        cleanAttendance[employeeNumber] = {
          employeeNumber,
          employeeName,

          week: cleanAttendancePeriod(
            record.week
          ),

          year: cleanAttendancePeriod(
            record.year
          ),

          allTime: cleanAttendancePeriod(
            record.allTime
          )
        };
      }

      if (
        Object.keys(cleanAttendance).length === 0
      ) {
        return res.status(400).json({
          success: false,
          error:
            'No valid employee attendance records were supplied.'
        });
      }

      const settings =
        await ScheduleSettings.findOneAndUpdate(
          {
            store
          },
          {
            $set: {
              attendance: cleanAttendance
            }
          },
          {
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true
          }
        ).lean();

      console.log(
        'Attendance saved by employee number:',
        Object.keys(cleanAttendance)
      );

      res.json({
        success: true,
        employeeCount:
          Object.keys(cleanAttendance).length,
        attendance:
          settings.attendance || {}
      });
    } catch (err) {
      console.error(
        'Attendance upload error:',
        err
      );

      res.status(500).json({
        success: false,
        error: err.message
      });
    }
  }
);


app.post(
  '/api/previous-week-review',
  ...managerOrExcelUpload,
  async (req, res) => {

  try {

    // Canonical store name, checked by requireStoreFromRequest
    const store = req.storeName;

    const {
      weekStart,
      weekEnd,
      employeeIdentifiers,
      previousScheduledShifts,
      previousActualShifts,
      previousActualHours,
      previousScheduledHours
    } = req.body;

    if (!store) {
      return res.status(400).json({
        success: false,
        error: 'Store is required.'
      });
    }

    await ScheduleSettings.findOneAndUpdate(
      { store },
      {
        $set: {
          previousWeekStart:
            weekStart
              ? new Date(`${weekStart}T12:00:00Z`)
              : null,

          previousWeekEnd:
            weekEnd
              ? new Date(`${weekEnd}T12:00:00Z`)
              : null,

          employeeIdentifiers:
            employeeIdentifiers || {},

          previousScheduledShifts:
            previousScheduledShifts || {},

          previousActualShifts:
            previousActualShifts || {},

          previousActualHours:
            previousActualHours || {},

          previousScheduledHours:
            previousScheduledHours || {}
        }
      },
      {
        upsert: true,
        returnDocument: 'after'
      }
    );

    // Keep a copy of this week in the history
    await saveWeekHistory(store, uploaderOf(req, store));

    res.json({
      success: true
    });

  } catch (err) {

    console.error(
      'Previous week review upload error:',
      err
    );

    res.status(500).json({
      success: false,
      error: err.message
    });

  }

});

function cleanTemplateObject(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return {}
  }

  return value
}

function cleanCoverageData(coverage) {
  const source =
    cleanTemplateObject(coverage)

  const cleaned = {}

  for (
    const [shiftId, rowValue] of
    Object.entries(source)
  ) {
    const row =
      cleanTemplateObject(rowValue)

    cleaned[String(shiftId)] = {
      label: String(
        row.label || shiftId
      ).trim(),

      monday: String(
        row.monday || ''
      ).trim(),

      tuesday: String(
        row.tuesday || ''
      ).trim(),

      wednesday: String(
        row.wednesday || ''
      ).trim(),

      thursday: String(
        row.thursday || ''
      ).trim(),

      friday: String(
        row.friday || ''
      ).trim(),

      saturday: String(
        row.saturday || ''
      ).trim(),

      sunday: String(
        row.sunday || ''
      ).trim()
    }
  }

  return cleaned
}

function escapeMongoRegex(value) {
  return String(value).replace(
    /[.*+?^${}()|[\]\\]/g,
    '\\$&'
  )
}
``

app.post(
  '/api/schedule-templates',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const {
        store,
        templateName,
        isDefault,
        templateData
      } = req.body

      const cleanStore =
        String(store || '').trim()

      const cleanTemplateName =
        String(templateName || '').trim()

      if (!cleanStore) {
        return res.status(400).json({
          success: false,
          error: 'store is required'
        })
      }

      if (!cleanTemplateName) {
        return res.status(400).json({
          success: false,
          error: 'templateName is required'
        })
      }

      if (cleanTemplateName.length > 100) {
        return res.status(400).json({
          success: false,
          error:
            'Template name cannot exceed ' +
            '100 characters.'
        })
      }

      if (
        !templateData ||
        typeof templateData !== 'object' ||
        Array.isArray(templateData)
      ) {
        return res.status(400).json({
          success: false,
          error:
            'templateData must be an object'
        })
      }

      const assignments =
        cleanTemplateObject(
          templateData.assignments
        )

      const managerCoverage =
        cleanCoverageData(
          templateData.managerCoverage
        )

      const associateCoverage =
        cleanCoverageData(
          templateData.associateCoverage
        )

      const cashierCoverage =
        cleanCoverageData(
          templateData.cashierCoverage
        )

      const hasManagerRows =
        Object.keys(
          managerCoverage
        ).length > 0

      const hasAssociateRows =
        Object.keys(
          associateCoverage
        ).length > 0

      const hasCashierRows =
        Object.keys(
          cashierCoverage
        ).length > 0

      if (
        !hasManagerRows &&
        !hasAssociateRows &&
        !hasCashierRows
      ) {
        return res.status(400).json({
          success: false,
          error:
            'The template does not contain ' +
            'any manager, associate, or ' +
            'cashier coverage rows.'
        })
      }

      const existingTemplate =
        await ScheduleTemplate.findOne({
          store: cleanStore,

          templateName: {
            $regex:
              `^${escapeMongoRegex(
                cleanTemplateName
              )}$`,

            $options: 'i'
          }
        }).lean()

      if (existingTemplate) {
        return res.status(409).json({
          success: false,
          error:
            'A template with this name already ' +
            'exists for this store.'
        })
      }

      const makeDefault =
        isDefault === true

      if (makeDefault) {
        await ScheduleTemplate.updateMany(
          {
            store: cleanStore,
            isDefault: true
          },
          {
            $set: {
              isDefault: false
            }
          }
        )
      }

      const template =
        await ScheduleTemplate.create({
          store: cleanStore,

          templateName:
            cleanTemplateName,

          isDefault:
            makeDefault,

          createdBy:
            req.user?.email ||
            req.user?.name ||
            '',

          templateData: {
            assignments,
            managerCoverage,
            associateCoverage,
            cashierCoverage,
            temporaryShifts: {},
            temporaryShiftNotes: {}
          }
        })

      return res.status(201).json({
        success: true,

        message:
          'Schedule template saved successfully.',

        template:
          template.toObject()
      })
    } catch (err) {
      console.error(
        'Schedule template creation error:',
        err
      )

      if (err?.code === 11000) {
        return res.status(409).json({
          success: false,
          error:
            'A template with this name already ' +
            'exists for this store.'
        })
      }

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'The schedule template could not be saved.'
      })
    }
  }
)

app.get(
  '/api/schedule-templates',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const store = String(
        req.query.store || ''
      ).trim();

      if (!store) {
        return res.status(400).json({
          success: false,
          error: 'store is required'
        });
      }

      const templates =
        await ScheduleTemplate.find({
          store
        })
          .select(
            '_id store templateName ' +
            'isDefault createdAt updatedAt'
          )
          .sort({
            isDefault: -1,
            templateName: 1
          })
          .lean();

      return res.json({
        success: true,
        templates
      });
    } catch (err) {
      console.error(
        'Schedule template list error:',
        err
      );

      return res.status(500).json({
        success: false,
        error:
          err.message ||
          'Schedule templates could not be loaded.'
      });
    }
  }
);

app.get(
  '/api/schedule-templates/:id',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const templateId = String(
        req.params.id || ''
      ).trim()

      const store = String(
        req.query.store || ''
      ).trim()

      if (
        !mongoose.Types.ObjectId.isValid(
          templateId
        )
      ) {
        return res.status(400).json({
          success: false,
          error: 'Invalid template ID'
        })
      }

      if (!store) {
        return res.status(400).json({
          success: false,
          error: 'store is required'
        })
      }

      const template =
        await ScheduleTemplate.findOne({
          _id: templateId,
          store
        }).lean()

      if (!template) {
        return res.status(404).json({
          success: false,
          error:
            'The selected template was not found.'
        })
      }

      return res.json({
        success: true,
        template
      })
    } catch (err) {
      console.error(
        'Schedule template retrieval error:',
        err
      )

      return res.status(500).json({
        success: false,
        error:
          'The schedule template could not be loaded.'
      })
    }
  }
)

// Save over an existing template: new shifts and assignments, same name
// and default setting
app.put(
  '/api/schedule-templates/:id',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const templateId = String(req.params.id || '').trim()
      const store = String(req.query.store || req.body?.store || '').trim()
      const templateData = req.body?.templateData

      if (!mongoose.Types.ObjectId.isValid(templateId)) {
        return res.status(400).json({ success: false, error: 'Invalid template ID' })
      }
      if (!store) {
        return res.status(400).json({ success: false, error: 'store is required' })
      }
      if (!templateData || typeof templateData !== 'object' || Array.isArray(templateData)) {
        return res.status(400).json({ success: false, error: 'templateData must be an object' })
      }

      const assignments = cleanTemplateObject(templateData.assignments)
      const managerCoverage = cleanCoverageData(templateData.managerCoverage)
      const associateCoverage = cleanCoverageData(templateData.associateCoverage)
      const cashierCoverage = cleanCoverageData(templateData.cashierCoverage)

      if (
        !Object.keys(managerCoverage).length &&
        !Object.keys(associateCoverage).length &&
        !Object.keys(cashierCoverage).length
      ) {
        return res.status(400).json({
          success: false,
          error: 'The template does not contain any manager, associate, or cashier coverage rows.'
        })
      }

      const template = await ScheduleTemplate.findOneAndUpdate(
        { _id: templateId, store },
        {
          $set: {
            templateData: {
              assignments,
              managerCoverage,
              associateCoverage,
              cashierCoverage,
              temporaryShifts: {},
              temporaryShiftNotes: {}
            }
          }
        },
        { new: true }
      ).lean()

      if (!template) {
        return res.status(404).json({
          success: false,
          error: 'The selected template was not found. It may have been deleted; reload the page.'
        })
      }

      return res.json({
        success: true,
        message: 'Schedule template saved successfully.',
        template
      })
    } catch (err) {
      console.error('Schedule template update error:', err)
      return res.status(500).json({
        success: false,
        error: 'The schedule template could not be saved.'
      })
    }
  }
)
app.delete(
  '/api/schedule-templates/:id',
  ...managerApi,
  requireStoreFromRequest(storeFromQueryOrBody),
  async (req, res) => {
    try {
      const templateId = String(
        req.params.id || ''
      ).trim()

      const store = String(
        req.query.store || ''
      ).trim()

      if (
        !mongoose.Types.ObjectId.isValid(
          templateId
        )
      ) {
        return res.status(400).json({
          success: false,
          error: 'Invalid template ID'
        })
      }

      if (!store) {
        return res.status(400).json({
          success: false,
          error: 'store is required'
        })
      }

      const deletedTemplate =
        await ScheduleTemplate.findOneAndDelete({
          _id: templateId,
          store
        }).lean()

      if (!deletedTemplate) {
        return res.status(404).json({
          success: false,
          error:
            'The selected template was not found.'
        })
      }

      return res.json({
        success: true,

        deletedTemplate: {
          _id:
            deletedTemplate._id,

          store:
            deletedTemplate.store,

          templateName:
            deletedTemplate.templateName,

          wasDefault:
            deletedTemplate.isDefault === true
        }
      })
    } catch (err) {
      console.error(
        'Schedule template deletion error:',
        err
      )

      return res.status(500).json({
        success: false,
        error:
          'The schedule template could not be deleted.'
      })
    }
  }
)



app.post(
  '/api/actuals/upload',
  ...managerOrExcelUpload,
  async (req, res) => {
  try {

    // Canonical store name, checked by requireStoreFromRequest
    const store = req.storeName;

    const {
      previousActualShifts,
      previousActualHours,
      previousScheduledHours
    } = req.body;

    if (!store) {
      return res.status(400).json({
        error: 'Store is required.'
      });
    }

    await ScheduleSettings.findOneAndUpdate(
      { store },
      {
        $set: {
          previousActualShifts:
            previousActualShifts || {},

          previousActualHours:
            previousActualHours || {},

          previousScheduledHours:
            previousScheduledHours || {}
        }
      },
      {
        upsert: true,
        returnDocument: 'after'
      }
    );

    // The actuals belong to the current previous week: update its history copy
    await saveWeekHistory(store, uploaderOf(req, store));

    res.json({
      success: true
    });

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: err.message
    });

  }
});


// ------------------------
// NOT FOUND AND ERRORS
// ------------------------
//
// These come after every route. Error details go to the server log only;
// visitors get a plain message (never a stack trace, whatever NODE_ENV is),
// as JSON for API calls and a simple page otherwise.

function wantsJson(req) {
  return req.path.startsWith('/api/') ||
    req.xhr ||
    (req.get('accept') || '').includes('application/json')
}

function errorPage(status, title, message) {
  return '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(title)}</title>` +
    '<link rel="icon" type="image/png" href="/Images/Enjoy%20Logo%20Heron.png"></head>' +
    '<body style="margin:0;background:#f6f6f6;font-family:Segoe UI,Arial,sans-serif;color:#1f2937;">' +
    '<div style="max-width:520px;margin:12vh auto;padding:28px;background:#fff;border-radius:12px;' +
    'box-shadow:0 6px 18px rgba(0,0,0,.08);text-align:center;">' +
    `<div style="font-size:14px;color:#64748b;">Error ${status}</div>` +
    `<h1 style="margin:8px 0 12px;font-size:22px;">${escapeHtml(title)}</h1>` +
    `<p style="color:#475569;">${escapeHtml(message)}</p>` +
    '<p><a href="/" style="display:inline-block;margin-top:8px;padding:9px 16px;background:#2120ba;' +
    'color:#fff;border-radius:6px;text-decoration:none;">Back to home</a></p>' +
    '</div></body></html>'
}

// No route matched
app.use((req, res) => {
  if (wantsJson(req)) {
    return res.status(404).json({ success: false, error: 'Not found.' })
  }
  res.status(404).type('html').send(
    errorPage(404, 'Page not found', 'That page doesn\'t exist. Check the address, or go back to the home page.')
  )
})

// Anything a route threw or passed to next(err)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)

  // Unreadable or oversized request bodies are the sender's problem, not ours
  let status = 500
  if (err.type === 'entity.parse.failed') status = 400
  else if (err.type === 'entity.too.large') status = 413
  else if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) status = err.status

  if (status >= 500) {
    console.error(`Unhandled error on ${req.method} ${req.originalUrl}:`, err)
  }

  const message =
    status === 400 ? 'The request could not be read.' :
    status === 413 ? 'The request was too large.' :
    status < 500 ? 'The request could not be completed.' :
    'Something went wrong on our end. Please try again in a moment.'

  if (wantsJson(req)) {
    return res.status(status).json({ success: false, error: message })
  }
  res.status(status).type('html').send(
    errorPage(status, status >= 500 ? 'Something went wrong' : 'Request problem', message)
  )
})

// A background task (email, cron job) that failed without its own handler
// is logged instead of crashing the server
process.on('unhandledRejection', err => {
  console.error('Unhandled promise rejection:', err)
})

startNextMonthRequestsEmailJob();
startWeeklyBackupJob();
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`)
})