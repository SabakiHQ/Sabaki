import assert from 'assert/strict'

import * as gametree from '../src/modules/gametree.js'

describe('gametree', () => {
  describe('getBoard', () => {
    let boardOf = (size) => {
      let tree = gametree.new().mutate((draft) => {
        draft.updateProperty(draft.root.id, 'SZ', [size])
      })

      gametree.clearBoardCache()

      return gametree.getBoard(tree, tree.root.id)
    }
    let dimensions = (board) => [board.width, board.height]

    it('takes the board size from SZ', () => {
      assert.deepEqual(dimensions(boardOf('13')), [13, 13])
      assert.deepEqual(dimensions(boardOf('9:13')), [9, 13])
    })

    // A file with a size no board can have used to take the whole app down:
    // go-board refuses to build such a board.
    it('falls back to 19 for a size that is no positive integer', () => {
      for (let size of ['19.5', '-5', '0', '', 'large', '9:13.5']) {
        let [width, height] = dimensions(boardOf(size))

        assert.ok(Number.isInteger(width) && width > 0, `SZ[${size}]`)
        assert.ok(Number.isInteger(height) && height > 0, `SZ[${size}]`)
      }

      assert.deepEqual(dimensions(boardOf('19.5')), [19, 19])
      assert.deepEqual(dimensions(boardOf('-5')), [19, 19])
      assert.deepEqual(dimensions(boardOf('9:13.5')), [9, 19])
    })
  })

  describe('nextMoveNumber', () => {
    let next = (data, moveNumber) => gametree.nextMoveNumber({data}, moveNumber)

    it('counts nodes with a move', () => {
      assert.strictEqual(next({B: ['dd']}, 4), 5)
      assert.strictEqual(next({W: ['']}, 4), 5)
      assert.strictEqual(next({C: ['Hint']}, 4), 4)
      assert.strictEqual(next({AB: ['dd']}, 4), 4)
    })

    it('takes the number from MN, also without a move', () => {
      assert.strictEqual(next({B: ['dd'], MN: ['3']}, 10), 3)
      assert.strictEqual(next({AE: ['dd'], MN: ['0']}, 10), 0)
    })

    it('ignores an MN that is no number', () => {
      assert.strictEqual(next({B: ['dd'], MN: ['']}, 4), 5)
      assert.strictEqual(next({C: [''], MN: ['x']}, 4), 4)
    })
  })

  describe('getGameInfo', () => {
    it('reads the ruleset from RU', () => {
      let tree = gametree.new().mutate((draft) => {
        draft.updateProperty(draft.root.id, 'RU', ['Japanese'])
      })

      assert.strictEqual(gametree.getGameInfo(tree).ruleset, 'Japanese')
    })

    it('has no ruleset when there is no RU', () => {
      assert.strictEqual(gametree.getGameInfo(gametree.new()).ruleset, null)
    })
  })

  describe('setGameInfo', () => {
    it('writes the ruleset to RU', () => {
      let tree = gametree.setGameInfo(gametree.new(), {ruleset: 'Chinese'})

      assert.deepEqual(tree.root.data.RU, ['Chinese'])
      assert.strictEqual(gametree.getGameInfo(tree).ruleset, 'Chinese')
    })

    it('removes RU when the ruleset is cleared', () => {
      let tree = gametree.setGameInfo(gametree.new(), {ruleset: 'AGA'})

      for (let empty of [null, '']) {
        let cleared = gametree.setGameInfo(tree, {ruleset: empty})

        assert.ok(!('RU' in cleared.root.data))
      }
    })

    it('leaves RU alone when the ruleset is not given', () => {
      let tree = gametree.setGameInfo(gametree.new(), {ruleset: 'AGA'})
      let renamed = gametree.setGameInfo(tree, {gameName: 'Game'})

      assert.deepEqual(renamed.root.data.RU, ['AGA'])
    })
  })

  describe('getMoveNumber', () => {
    it('counts the moves up to a node, starting over at MN', () => {
      let ids = []
      let tree = gametree.new().mutate((draft) => {
        let id = draft.root.id
        for (let data of [
          {C: ['Hint']},
          {B: ['dd']},
          {AW: ['qq']},
          {W: ['pp']},
          {AB: ['cc'], MN: ['0']},
          {B: ['dp']},
        ]) {
          id = draft.appendNode(id, data)
          ids.push(id)
        }
      })

      assert.strictEqual(gametree.getMoveNumber(tree, tree.root.id), 0)
      assert.deepStrictEqual(
        ids.map((id) => gametree.getMoveNumber(tree, id)),
        [0, 1, 1, 2, 0, 1],
      )
    })
  })
})
