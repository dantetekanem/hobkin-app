## The brief has a checklist

The item's brief holds an explicit acceptance checklist. Every record that ends the run includes `acceptance: { head: "<git rev-parse HEAD>", checks: [{ criterion: "<exact checklist text without its list marker or A-number>", status: "passed", evidence: "<command and observed result>" }] }`. Report every criterion, the `failed` and `pending` ones too. Only a fully passed checklist on the final commit can finish the item.
