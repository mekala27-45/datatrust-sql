-- Fail if any scenario disappears or disagrees with the independent expected value.
select e.scenario as expected_case, m.scenario as actual_case, e.expected, m.actual
from {{ ref('expected') }} e
full outer join {{ ref('january_net_revenue') }} m using (scenario)
where e.scenario is null or m.scenario is null
   or e.expected is distinct from m.actual
