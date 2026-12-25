import { createContext, useContext } from "react";
import type { KotanaStore } from "./store";

/** 由 main.tsx 注入的唯一 store。 */
export const StoreContext = createContext<KotanaStore | null>(null);

/** 取当前 store；没有 Provider 说明组合根写错了。 */
export function useStore(): KotanaStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("KotanaStore 尚未挂载到组件树。");
  return store;
}
