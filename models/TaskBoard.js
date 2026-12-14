const mongoose = require('mongoose')

// The daily task board (views/task-board.ejs), one per store that uses it.
//
// TaskBoard: the store's board settings: who does which task on each
// weekday, department leads, meeting times, extra tasks, how-to text. Kept
// as one loose object (the page owns its shape); the server only checks
// key names and size. published: when each week's tasks were last sent to
// employees' schedule pages ({ "YYYY-MM-DD": { at, by } }).
//
// TaskBoardDay: one day's checklist: per task row, who is on it (when
// changed from the weekly assignment), done, score and manager sign-off.

const taskBoardSchema = new mongoose.Schema({
  store: { type: String, required: true, trim: true, unique: true },
  settings: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  published: { type: mongoose.Schema.Types.Mixed, default: () => ({}) }
}, {
  timestamps: true,
  minimize: false
})

const taskBoardDaySchema = new mongoose.Schema({
  store: { type: String, required: true, trim: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  // Monday of the date's week
  weekStart: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  rows: { type: mongoose.Schema.Types.Mixed, default: () => ({}) }
}, {
  timestamps: true,
  minimize: false
})

taskBoardDaySchema.index({ store: 1, date: 1 }, { unique: true })
taskBoardDaySchema.index({ store: 1, weekStart: 1 })

module.exports = {
  TaskBoard: mongoose.model('TaskBoard', taskBoardSchema),
  TaskBoardDay: mongoose.model('TaskBoardDay', taskBoardDaySchema)
}
