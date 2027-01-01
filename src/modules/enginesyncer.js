import EventEmitter from 'events'
import {existsSync} from 'fs'
import {dirname, resolve} from 'path'
import argvsplit from 'argv-split'
import {v4 as uuid} from 'uuid'

import {fromDimensions as newBoard} from '@sabaki/go-board'
import {Controller, ControllerStateTracker, Command} from '@sabaki/gtp'
import {parseCompressedVertices} from '@sabaki/sgf'

import i18n from '../i18n.js'
import {getBoard, getRootProperty} from './gametree.js'
import {equals} from './helper.js'
import {parseAnalysis, summarizeAnalysis} from './analysis.js'

const t = i18n.context('EngineSyncer')
const setting = {
  get: (key) => window.sabaki.setting.get(key),
}

const alpha = 'ABCDEFGHJKLMNOPQRSTUVWXYZ'
const quitTimeout = setting.get('gtp.engine_quit_timeout')
const stderrBufferSize = 10
const handshakeFailureDelay = 1000

export default class EngineSyncer extends EventEmitter {
  constructor(engine) {
    super()

    let {path, args, commands} = engine

    this._busy = false
    this._suspended = true
    this._analysis = null
    this._error = null
    this._stopRequested = false
    this._stopped = false
    this._stopCount = 0
    this._stderr = []
    this._lastTask = Promise.resolve()
    this._waitingTasks = 0

    this.id = uuid()
    this.engine = engine
    this.commands = []
    this.treePosition = null

    let absolutePath = resolve(path)
    let executePath = existsSync(absolutePath) ? absolutePath : path
    let executeArgs = [...argvsplit(args)]

    // In a Flatpak sandbox, host engine binaries can't be run directly; route
    // them through flatpak-spawn --host, preserving the working directory.
    if (process.env.FLATPAK_ID != null) {
      executeArgs = [
        '--host',
        `--directory=${dirname(absolutePath)}`,
        executePath,
        ...executeArgs,
      ]
      executePath = 'flatpak-spawn'
    }

    this.controller = new Controller(executePath, executeArgs, {
      cwd: dirname(absolutePath),
    })

    // If the engine stops during a sync, the state tracker starts over, which
    // would also start the engine again.
    let startController = this.controller.start.bind(this.controller)
    this.controller.start = () => {
      if (this._stopped) throw new Error('The engine has stopped')
      startController()
    }

    this.stateTracker = new ControllerStateTracker(this.controller)

    this.controller.on('stderr', ({content}) => {
      this._stderr = [...this._stderr, content].slice(-stderrBufferSize)
    })

    this.controller.on('started', () => {
      let engineProcess = this.controller.process

      this.treePosition = null
      this.analysis = null
      this.error = null
      this._stderr = []

      Promise.all([
        this.controller.sendCommand({name: 'name'}),
        this.controller.sendCommand({name: 'version'}),
        this.controller.sendCommand({name: 'protocol_version'}),
        this.controller
          .sendCommand({name: 'list_commands'})
          .then((response) => {
            this.commands = response.content.split('\n')
          }),
        ...(commands != null && commands.trim() !== ''
          ? commands
              .split(';')
              .filter((x) => x.trim() !== '')
              .map((command) =>
                this.controller.sendCommand(Command.fromString(command)),
              )
          : []),
      ]).catch(() => {
        // A dead process is reported by the 'stopped' handler below; a live one
        // that fails the handshake isn't speaking GTP. A dying one closes its
        // output before it exits, hence the delay.
        setTimeout(() => {
          if (
            this.controller.process === engineProcess &&
            !this._stopRequested
          ) {
            this.error = t('The engine did not respond to the GTP handshake.')
          }
        }, handshakeFailureDelay)
      })
    })

    this.controller.on('stopped', ({code, signal, error}) => {
      this._stopped = true
      this._stopCount++
      this.treePosition = null
      this.analysis = null

      if (!this._stopRequested) {
        this.error = this._describeFailure({code, signal, error})
      }
    })

    this.controller.on(
      'command-sent',
      async ({command, subscribe, getResponse}) => {
        if (
          command.name.match(/^(lz-)?(genmove_)?analyze$/) != null ||
          command.args.length > 0
        ) {
          // Handle analysis commands

          let sign = command.args[0].toUpperCase() === 'W' ? -1 : 1
          let boardsize = this.stateTracker.state.boardsize || [19, 19]
          let board = newBoard(...boardsize)
          // kata-analyze reports a float winrate; lz-analyze/analyze report an
          // integer in ten-thousandths.
          let winrateFormat = command.name.startsWith('kata')
            ? 'float'
            : 'integer'

          subscribe(({line}) => {
            // Parse analysis info

            if (line.startsWith('info ')) {
              let variations = parseAnalysis(line, board, winrateFormat)
              if (variations.length === 0) return

              this.analysis = {
                sign,
                variations,
                ...summarizeAnalysis(variations),
              }
            } else if (line.startsWith('play ')) {
              this.analysis = null

              // Resigning leaves the board as it is.
              if (line.trim().toLowerCase() === 'play resign') return

              sign = -sign
              this.treePosition = null
            }
          })
        }

        // sendAbort() doesn't wait for the command before it, so a change that
        // it sees isn't its own.
        if (command.name !== 'protocol_version') {
          // Invalidate treePosition

          let {treePosition} = this
          let {history} = this.state
          let prevLength = history?.length

          await getResponse().catch(() => {})

          if (
            this.treePosition === treePosition &&
            (this.state.history !== history || history?.length !== prevLength)
          ) {
            this.treePosition = null
            this.analysis = null
          }
        }
      },
    )

    // Sync properties

    for (let eventName of [
      'started',
      'stopped',
      'command-sent',
      'response-received',
    ]) {
      this.controller.on(eventName, () => {
        this.busy = this.controller.busy
        this.suspended = this.controller.process == null
      })
    }
  }

  get state() {
    return this.stateTracker.state
  }

  get busy() {
    return this._busy
  }

  set busy(value) {
    if (value !== this._busy) {
      this._busy = value
      this.emit('busy-changed')
    }
  }

  get suspended() {
    return this._suspended
  }

  set suspended(value) {
    if (value !== this._suspended) {
      this._suspended = value
      this.emit('suspended-changed')
    }
  }

  get analysis() {
    return this._analysis
  }

  set analysis(value) {
    if (value !== this._analysis) {
      this._analysis = value
      this.emit('analysis-update')
    }
  }

  get error() {
    return this._error
  }

  set error(value) {
    if (value !== this._error) {
      this._error = value
      this.emit('error-changed')
    }
  }

  _describeFailure({code, signal, error}) {
    let reason =
      error == null
        ? signal != null
          ? t((p) => `The engine was terminated by ${p.signal}.`, {signal})
          : code == null
            ? t('The engine stopped unexpectedly.')
            : t(
                (p) => `The engine stopped unexpectedly (exit code ${p.code}).`,
                {code},
              )
        : error.code === 'ENOENT'
          ? t('Could not find the engine executable.')
          : ['EACCES', 'EISDIR', 'EFTYPE', 'UNKNOWN'].includes(error.code)
            ? t('The engine executable cannot be run.')
            : error.message

    // Engines often sign off with a usage block or a blank line, so quote back
    // the last line that actually says something.
    let lastLine = this._stderr.filter((line) => line.trim() !== '').pop()

    return lastLine == null ? reason : `${reason}\n\n${lastLine}`
  }

  start() {
    this._stopped = false
    this._stopRequested = false
    this.controller.start()
  }

  async stop() {
    this._stopRequested = true
    this._stopCount++
    await this.controller.stop(quitTimeout)
  }

  async sendAbort() {
    if (this.controller.busy) {
      try {
        await this.controller.sendCommand({name: 'protocol_version'})
      } catch (err) {
        // Best-effort interrupt: callers don't await this, so swallow the
        // rejection when the engine has already stopped.
      }
    }
  }

  get hasWaitingTasks() {
    return this._waitingTasks > 0
  }

  // Tasks take turns, so that nothing can change the engine's board between
  // syncing it and sending the command that relies on it.
  async _queueTask(task) {
    this.sendAbort()
    this._waitingTasks++

    let stopCount = this._stopCount
    let result = this._lastTask.then(async () => {
      this._waitingTasks--

      // An engine that has stopped meanwhile would be started again.
      if (stopCount !== this._stopCount) return

      this._stopped = false
      if (this.controller.process == null) this._stopRequested = false

      try {
        return await task()
      } catch (err) {
        // Stopping the engine on purpose cancels the task.
        if (!this._stopRequested) throw err
      }
    })

    this._lastTask = result.catch(() => {})
    return await result
  }

  // Doesn't wait for its turn, so this is only for use inside a task.
  async sendCommand(command, subscriber) {
    let response = this.controller.sendCommand(command, subscriber)

    // The interrupt for the tasks behind this one came too early to stop it.
    if (this.hasWaitingTasks) this.sendAbort()

    return await response
  }

  async queueCommand(command, subscriber) {
    return await this._queueTask(() => this.sendCommand(command, subscriber))
  }

  // Does nothing if `when` says so once it is this task's turn. `next` belongs
  // to the same task, so it can rely on the position.
  async sync(tree, id, {when = () => true, next = () => {}} = {}) {
    // This also caches the board, so it can't wait until the tree is outdated.
    let board = getBoard(tree, id)

    await this._queueTask(async () => {
      if (!when()) return

      await this._sync(tree, id, board)
      await next()
    })
  }

  async _sync(tree, id, board) {
    if (!board.isValid()) {
      throw new Error(t('GTP engines don’t support invalid board positions.'))
    } else if (Math.max(board.width, board.height) > alpha.length) {
      throw new Error(
        t(
          (p) =>
            `GTP engines only support board sizes that don’t exceed ${p.length}.`,
          {
            length: alpha.length,
          },
        ),
      )
    }

    let komi = +getRootProperty(tree, 'KM', 0)
    let boardsize = [board.width, board.height]

    // Replay

    let engineBoard = newBoard(board.width, board.height)
    let history = []
    let boardSynced = true
    let nodes = [...tree.listNodesVertically(id, -1, {})].reverse()

    for (let node of nodes) {
      let placedHandicapStones = false

      if (
        node.data.AB &&
        node.data.AB.length >= 2 &&
        engineBoard.isEmpty() &&
        (await this.stateTracker.knowsCommand('set_free_handicap'))
      ) {
        // Place handicap stones

        let vertices = []
          .concat(...node.data.AB.map(parseCompressedVertices))
          .sort()
        let coords = vertices
          .map((v) => board.stringifyVertex(v))
          .filter((x) => x != null)
          .filter((x, i, arr) => i === 0 || x !== arr[i - 1])

        if (coords.length > 0) {
          history.push({name: 'set_free_handicap', args: coords})

          for (let vertex of vertices) {
            if (engineBoard.get(vertex) !== 0) continue

            engineBoard = engineBoard.makeMove(1, vertex)
          }

          placedHandicapStones = true
        }
      }

      for (let prop of ['B', 'W', 'AB', 'AW']) {
        if (node.data[prop] == null || (placedHandicapStones && prop === 'AB'))
          continue

        let color = prop.slice(-1)
        let sign = color === 'B' ? 1 : -1
        let vertices = [].concat(
          ...node.data[prop].map(parseCompressedVertices),
        )

        for (let vertex of vertices) {
          if (engineBoard.has(vertex) && engineBoard.get(vertex) !== 0) continue

          let coord = !engineBoard.has(vertex)
            ? 'pass'
            : board.stringifyVertex(vertex)

          history.push({name: 'play', args: [color, coord]})
          engineBoard = engineBoard.makeMove(sign, vertex)
        }
      }
    }

    if (!equals(engineBoard.signMap, board.signMap)) {
      boardSynced = false
    }

    // Incremental rearrangement

    if (!boardSynced) {
      history = equals(this.state.boardsize, boardsize)
        ? [...(this.state.history ?? [])]
        : []
      engineBoard = newBoard(board.width, board.height)

      for (let command of history) {
        if (command.name === 'play') {
          let [color, coord] = command.args
          let sign = color.toUpperCase() === 'B' ? 1 : -1

          engineBoard = engineBoard.makeMove(sign, board.parseVertex(coord))
        } else if (command.name === 'set_free_handicap') {
          for (let coord of command.args) {
            engineBoard = engineBoard.makeMove(1, board.parseVertex(coord))
          }
        }
      }

      let diff = engineBoard.diff(board).filter((v) => board.get(v) !== 0)

      for (let vertex of diff) {
        let sign = board.get(vertex)
        let color = sign > 0 ? 'B' : 'W'
        let coord = board.stringifyVertex(vertex)

        history.push({name: 'play', args: [color, coord]})
        engineBoard = engineBoard.makeMove(sign, vertex)
      }

      if (equals(engineBoard.signMap, board.signMap)) {
        boardSynced = true
      }
    }

    // Complete rearrangement

    if (!boardSynced) {
      history = []
      engineBoard = newBoard(board.width, board.height)

      for (let x = 0; x < board.width; x++) {
        for (let y = 0; y < board.height; y++) {
          let vertex = [x, y]
          let sign = board.get(vertex)
          let color = sign > 0 ? 'B' : 'W'
          if (sign === 0) continue

          history.push({
            name: 'play',
            args: [color, board.stringifyVertex(vertex)],
          })
          engineBoard = engineBoard.makeMove(sign, vertex)
        }
      }

      if (equals(engineBoard.signMap, board.signMap)) {
        boardSynced = true
      }
    }

    if (!boardSynced) {
      throw new Error(
        t('Current board arrangement can’t be recreated on the GTP engine.'),
      )
    }

    try {
      await this.stateTracker.sync({komi, boardsize, history})
    } catch (err) {
      throw new Error(t('GTP engine can’t be synced to current state.'))
    }

    this.treePosition = id
    this.analysis = null
  }
}
