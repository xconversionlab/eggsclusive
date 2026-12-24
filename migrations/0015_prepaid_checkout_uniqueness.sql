-- Prevent concurrent checkout requests creating duplicate unpaid orders.
create unique index if not exists native_orders_one_unpaid_prepaid_per_customer
  on native_orders(customer_id)
  where payment_method='razorpay' and payment_status='pending' and status='placed';
