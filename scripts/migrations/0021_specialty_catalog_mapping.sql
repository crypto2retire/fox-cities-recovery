CREATE TABLE specialty_catalog_mapping (
 contractor_id text NOT NULL REFERENCES contractors(id) ON DELETE CASCADE,
 catalog_revision text NOT NULL,catalog_item_id text NOT NULL,hub_item_id text NOT NULL,
 PRIMARY KEY(contractor_id,catalog_revision,catalog_item_id),UNIQUE(contractor_id,catalog_revision,hub_item_id)
);
