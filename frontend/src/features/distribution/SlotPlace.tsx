import { createContext, useContext } from 'react';

/** The number the photos on the page belong to. */
const SlotPlaceContext = createContext<{ schedule: string; number: number } | null>(null);
export const SlotPlaceProvider = SlotPlaceContext.Provider;
export const useSlotPlace = () => useContext(SlotPlaceContext);
