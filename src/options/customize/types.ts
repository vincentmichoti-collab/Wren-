/** Yours: what is installed. Discover: what can be added. Both: connectors' one page, installed first. */
export type Mode = 'yours' | 'discover' | 'both';
export type Filter = 'all' | 'enabled' | 'disabled' | 'remote' | 'local';
export type Sort = 'recent' | 'name';

export interface ViewProps {
  mode: Mode;
  search: string;
  filter: Filter;
  sort: Sort;
  /** The add dialog open, by the id the Add menu gave, or null. */
  adding: string | null;
  setAdding: (id: string | null) => void;
  flash: (text: string, tone?: 'ok' | 'error' | 'info') => void;
}
