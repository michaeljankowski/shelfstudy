import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import './BackButton.css';

// Goes back to wherever the user came from inside the app. Opened directly (a bookmark, a reload)
// there is nothing to go back to, so it leads to My Folders instead.
export default function BackButton() {
  const navigate = useNavigate();
  // key is 'default' only on the first page of a session
  const cameFromApp = useLocation().key !== 'default';

  return (
    <button type="button" className="btn-secondary back-button" onClick={() => (cameFromApp ? navigate(-1) : navigate('/folders'))}>
      <ArrowLeft size={18} aria-hidden="true" />
      {cameFromApp ? 'Back' : 'My Folders'}
    </button>
  );
}
