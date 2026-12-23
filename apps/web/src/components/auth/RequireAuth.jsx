import { useAuth } from '../../services/auth/context';
import { EmptyState, SkeletonCard } from '../ui/primitives';
import { SignInPanel } from './SignInPanel';

/**
 * Shows `children` only to a signed-in farmer. Everyone else sees why and, when sign-in is configured, how to sign
 * in. It never renders the personal content (and so never requests it) for an anonymous visitor.
 *
 * @param {{ children: import('react').ReactNode }} props
 */
export function RequireAuth({ children }) {
  const auth = useAuth();
  switch (auth.status) {
    case 'signed-in':
      return children;
    case 'loading':
      return (
        <div role="status" aria-busy="true" aria-label="Checking your sign-in">
          <SkeletonCard />
        </div>
      );
    case 'signed-out':
      return auth.service ? <SignInPanel service={auth.service} /> : null;
    default:
      return (
        <EmptyState
          icon="lock"
          title="Sign-in is not available yet"
          message="Saving your place and crops needs sign-in, which is not switched on for this app yet. Prices, markets, commodities and forecasts work without it."
        />
      );
  }
}
