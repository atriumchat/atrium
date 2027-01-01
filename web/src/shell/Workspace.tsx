import { MessageRoute } from '../chat/MessageTools';
import { Shell } from './Shell';

// These all belong to the signed-in application and load together, in parallel with bootstrap.
export { connectSocket } from '../socket';
export { endSession } from '../account/session';

export function Workspace() {
  return <><Shell /><MessageRoute /></>;
}
