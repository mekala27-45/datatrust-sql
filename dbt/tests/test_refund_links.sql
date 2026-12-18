select r.scenario, r.id
from {{ ref('refunds') }} r
left join {{ ref('sales') }} s on s.scenario = r.scenario and s.id = r.sale_id
where s.id is null
