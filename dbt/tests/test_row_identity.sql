select scenario, id, 'sales' as origin
from {{ ref('sales') }}
group by scenario, id
having count(*) > 1 or id is null or scenario is null
union all
select scenario, id, 'refunds' as origin
from {{ ref('refunds') }}
group by scenario, id
having count(*) > 1 or id is null or scenario is null
