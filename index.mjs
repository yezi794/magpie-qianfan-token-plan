// Entry module: exports the Magpie / OpenCode v1 plugin function only.
import { createQianfanTokenPlanHooks } from "./src/qianfan.mjs"

export const QianfanTokenPlanPlugin = async (input = {}, options = {}) => {
  return createQianfanTokenPlanHooks(input, options)
}