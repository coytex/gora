import {call} from '../../native';
import {MUTATIONS, type ProcedurePath, type Procedures} from '../contracts';

/** A typed call of a settings procedure: the contract knows its input, its answer and whether it is a mutation. */
export const rpc = <P extends ProcedurePath>(path: P, input: Procedures[P][0]): Promise<Procedures[P][1]> => call<Procedures[P][1]>(path, input, MUTATIONS.has(path));
