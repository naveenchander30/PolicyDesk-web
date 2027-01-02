export type Client = {
  id: string;
  name: string;
  customer_id?: string | null;
  phone: string;
  email?: string | null;
  notes?: string | null;
  created_at: string;
};

export type ClientInput = {
  name: string;
  customer_id?: string | null;
  phone: string;
  email?: string | null;
  notes?: string | null;
};
