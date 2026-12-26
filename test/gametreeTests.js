import assert from 'assert'

import * as gametree from '../src/modules/gametree.js'

describe('gametree', () => {
  describe('getNumberedMoveNodes', () => {
    let buildTree = (nodes) => {
      let tree = gametree.new()
      let parentId = tree.root.id

      for (let data of nodes) {
        tree = tree.mutate((draft) => {
          parentId = draft.appendNode(parentId, data)
        })
      }

      return {tree, treePosition: parentId}
    }

    it('does not count setup/edit nodes as moves', () => {
      let {tree, treePosition} = buildTree([
        {AB: ['dd', 'pp'], AW: ['dp']}, // edited position
        {AB: ['dd', 'pp'], AW: ['dp', 'pd']}, // edited again
        {B: ['qq']},
      ])

      let moves = gametree.getNumberedMoveNodes(tree, treePosition)

      assert.deepStrictEqual(
        moves.map(({node, moveNumber}) => [
          node.data.B ?? node.data.W,
          moveNumber,
        ]),
        [[['qq'], 1]],
      )
    })

    it('numbers consecutive moves starting at one and counts passes', () => {
      let {tree, treePosition} = buildTree([
        {AB: ['dd']},
        {B: ['qq']},
        {W: ['pq']},
        {B: []},
        {W: ['po']},
      ])

      let moves = gametree.getNumberedMoveNodes(tree, treePosition)

      assert.deepStrictEqual(
        moves.map(({moveNumber}) => moveNumber),
        [1, 2, 3, 4],
      )
    })
  })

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
})
