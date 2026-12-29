import { NoticeBar } from '../../shared/ui/FloatingBar';

/** Tells that Taper has just updated itself; the host takes it away with the first touch. */
export function UpdatedNotice() {
  return (
    <NoticeBar label="Taper updated">
      <span role="status">Taper updated</span>
    </NoticeBar>
  );
}
