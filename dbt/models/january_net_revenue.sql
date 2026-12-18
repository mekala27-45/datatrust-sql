-- Scenario IDs partition the independent examples. A sale ID can recur in a different case.
with refunds_to_close as (
    select scenario, sale_id, sum(amount) as refunded
    from {{ ref('refunds') }}
    where refunded_on < date '2026-02-01'
    group by scenario, sale_id
),
net_sales as (
    select s.scenario, sum(s.amount - coalesce(r.refunded, 0)) as total
    from {{ ref('sales') }} s
    left join refunds_to_close r
        on r.scenario = s.scenario and r.sale_id = s.id
    where s.status = 'paid'
        and s.sold_on >= date '2026-01-01'
        and s.sold_on < date '2026-02-01'
    group by s.scenario
),
scenarios as (
    select scenario from {{ ref('expected') }}
)
select s.scenario, coalesce(n.total, 0) as actual
from scenarios s
left join net_sales n on n.scenario = s.scenario
