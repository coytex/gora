import {createContext} from 'react';
import type {Resource} from '../api';
import type {WaitingList} from './waiting';

/**
 * The one `waiting.list` resource of the shell (it feeds the badge on Чаты): Главная and «Ждёт вас» read it instead of polling a second
 * and third copy. Without a provider (a screen mounted alone, a preview) they fall back to their own resource.
 */
export const WaitingShare = createContext<Resource<WaitingList> | null>(null);
