const mongoose = require('mongoose')

// A request to swap shifts on a store's approved schedule for one week.
//
//   trade:    the requester and a coworker exchange one shift each
//   giveaway: the requester's shift goes to a coworker who isn't working then
//
// The coworker accepts (or declines), then a manager or admin of the store
// approves (or denies). Approving changes the approved schedule. Status:
//   awaiting-coworker -> awaiting-manager -> approved
//   declined (by the coworker), denied (by a manager), cancelled (by the
//   requester), failed (the schedule changed so the swap no longer fits)

const personSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  name: String
}, { _id: false })

const sideSchema = new mongoose.Schema({
  // lib/scheduleEmails.js personKeyOf: employee number, or "name:<name>"
  key: { type: String, required: true, maxlength: 140 },
  name: { type: String, required: true, maxlength: 100 },
  employeeNumber: { type: String, default: '', maxlength: 32 },
  // manager | associate | cashier
  roleType: { type: String, required: true },
  // The shift this person gives up (empty for the coworker in a give-away)
  day: { type: String, default: '' },
  shift: { type: String, default: '', maxlength: 60 }
}, { _id: false })

const shiftSwapSchema = new mongoose.Schema({
  store: { type: String, required: true, trim: true },
  weekStart: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  type: { type: String, enum: ['trade', 'giveaway'], required: true },

  from: { type: sideSchema, required: true },
  to: { type: sideSchema, required: true },
  note: { type: String, trim: true, maxlength: 500, default: '' },

  status: {
    type: String,
    enum: ['awaiting-coworker', 'awaiting-manager', 'approved', 'declined', 'denied', 'cancelled', 'failed'],
    required: true
  },

  requestedBy: personSchema,
  coworkerAnswer: { by: personSchema, at: Date },
  decision: { by: personSchema, at: Date, note: String }
}, {
  timestamps: true
})

shiftSwapSchema.index({ store: 1, weekStart: 1, status: 1 })
shiftSwapSchema.index({ status: 1, store: 1 })

module.exports = mongoose.model('ShiftSwap', shiftSwapSchema)
