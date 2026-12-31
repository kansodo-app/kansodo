import { ArrowRight, Check, CheckCheck, Leaf } from 'lucide-react';
import Brand from './Brand';
import { register, signIn } from '../shared/auth';

export default function SignedOut({
  onAction,
}: {
  onAction: (action: () => Promise<void>) => void;
}) {
  return (
    <div className="welcome-page">
      <header className="welcome-header">
        <Brand />
      </header>
      <main className="welcome-main">
        <div className="welcome-copy">
          <h1>
            Your tasks.
            <br />
            <em>Your pace.</em>
          </h1>
          <p>Keep your tasks, notes, and due dates together in one private place.</p>
          <div className="welcome-actions">
            <button className="button primary" onClick={() => onAction(register)}>
              Create your account
              <ArrowRight size={17} />
            </button>
            <button className="button text-button" onClick={() => onAction(signIn)}>
              Sign in
              <ArrowRight size={17} />
            </button>
          </div>
        </div>
        <div className="welcome-art" aria-hidden="true">
          <div className="art-orbit" />
          <div className="art-orbit orbit-two" />
          <div className="art-leaf">
            <Leaf size={110} strokeWidth={0.8} />
          </div>
          <div className="art-card">
            <span className="small-label">MY TASKS</span>
            <div>
              <span className="art-check">
                <Check size={15} />
              </span>
              <span>Plan the week</span>
            </div>
            <div className="art-line" />
            <div className="art-line short" />
            <span className="art-card-footer">
              <CheckCheck size={15} /> Completed
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
