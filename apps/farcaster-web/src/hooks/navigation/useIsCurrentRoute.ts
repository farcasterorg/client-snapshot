import { useMemo } from 'react';
import { matchRoutes, useLocation } from 'react-router-dom';

import { routeMatchers } from '~/constants/routes';
import { Route } from '~/types';

const useIsCurrentRoute = ({ path }: Pick<Route, 'path'>) => {
  const location = useLocation();

  return useMemo(() => {
    const matches = matchRoutes(routeMatchers, location);

    return (matches || []).some((match) => match.route.path === path);
  }, [location, path]);
};

export { useIsCurrentRoute };
