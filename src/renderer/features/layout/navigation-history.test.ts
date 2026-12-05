import { expect, it } from "vitest"
import { currentLocation, moveHistory, visitLocation, type NavigationHistoryState } from "./navigation-history"
const same = (a: string, b: string) => a === b
const empty = (): NavigationHistoryState<string> => ({ entries: [], index: -1 })
it("moves back and forward through visited locations", () => {
 let state=visitLocation(visitLocation(visitLocation(empty(),"a",same),"b",same),"c",same)
 state=moveHistory(state,-1);expect(currentLocation(state)).toBe("b")
 state=moveHistory(state,-1);expect(currentLocation(state)).toBe("a")
 state=moveHistory(state,1);expect(currentLocation(state)).toBe("b")
})
it("discards forward history when visiting a new branch",()=>{
 let state=visitLocation(visitLocation(empty(),"a",same),"b",same)
 state=visitLocation(moveHistory(state,-1),"c",same)
 expect(state).toEqual({entries:["a","c"],index:1})
 expect(moveHistory(state,1)).toEqual(state)
})
it("updates current metadata without adding an entry or truncating forward history",()=>{
 const state={entries:[{id:"a",label:"old"},{id:"b",label:"B"}],index:0}
 const next=visitLocation(state,{id:"a",label:"updated"},(a,b)=>a.id===b.id)
 expect(next).toEqual({entries:[{id:"a",label:"updated"},{id:"b",label:"B"}],index:0})
 expect(state.entries[0].label).toBe("old")
})
it("keeps movement bounded and empty histories empty",()=>{
 expect(currentLocation(empty())).toBeNull()
 expect(moveHistory(empty(),-1)).toEqual(empty())
 const state=visitLocation(empty(),"a",same)
 expect(moveHistory(state,-1)).toEqual(state)
 expect(moveHistory(state,1)).toEqual(state)
})
it("retains newest entries at the configured limit",()=>{
 let state=empty()
 for(const location of ["a","b","c","d"]) state=visitLocation(state,location,same,2)
 expect(state).toEqual({entries:["c","d"],index:1})
 expect(currentLocation(moveHistory(state,-1))).toBe("c")
})
