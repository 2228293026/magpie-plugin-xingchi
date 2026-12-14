// 打包会改写 input 开头，前缀缓存随之失效。所以只有真碰到上限那一轮才打包，
// 不能提前留出余量就每轮重打包（issue #11 / #16）。
import { expect, test } from "bun:test"
import { countResponsesModelTurns, packResponsesHistory } from "../history.mjs"

function turns(count) {
  const input = []
  for (let i = 1; i <= count; i++) {
    input.push({ role: "user", content: `question ${i}` })
    input.push({ role: "assistant", content: `answer ${i}` })
  }
  return input
}

test("到达上限才打包，打包后留出的余量不会立刻触发下一次打包", () => {
  const limit = 20
  const beforeLimit = turns(limit - 4)
  expect(packResponsesHistory(beforeLimit, undefined, limit)).toBe(beforeLimit)

  const atLimit = turns(limit)
  const packed = packResponsesHistory(atLimit, undefined, limit)
  expect(packed).not.toBe(atLimit)
  expect(countResponsesModelTurns(packed)).toBe(limit - 5)

  // 打包后原生部分只有 limit-5 条，再多一条仍远未到上限：这一轮不该重打包。
  const nextTurn = turns(limit - 4)
  expect(packResponsesHistory(nextTurn, undefined, limit)).toBe(nextTurn)
})

test("上一轮已打包的请求，这一轮仍未到上限时原文不动", () => {
  const limit = 20
  const packed = packResponsesHistory(turns(limit), undefined, limit)
  expect(packResponsesHistory(packed, undefined, limit)).toBe(packed)
})
