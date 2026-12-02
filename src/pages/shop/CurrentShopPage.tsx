import { useContext, useEffect, useState } from 'react';

import { UseFormReturn } from 'react-hook-form';
import { z } from 'zod';
import { Product } from '@/types';
import { ProductsCreateFormSchema } from '@/utils/formValidations';

import { handleProductsInput } from '@/utils/handleProductsInput';
import { dedupeIncomingItems } from '@/utils/dedupeIncomingItems';
import { getVisibleItems } from '@/utils/itemVisibility';
import { getSortedCategoryGroups } from '@/utils/categories';
import { addProductsToShop } from '@/utils/addProductsToShop';

import { UserContext } from '@/context/commom/UserContext';
import { useMediaQuery } from '@/hooks/useMediaQuery';

import productsBlankStateSVG from '@/assets/images/products-blank-state.svg';
import cartBlankStateSVG from '@/assets/images/cart-blank-state.svg';

import CompleteShopBar from '@/pages/shop/CompleteShopBar';

import PurchaseHero from '@/components/purchase/PurchaseHero';
import AddItemsFromTemplateSheet from '@/components/purchase/AddItemsFromTemplateSheet';
import AddItemsByTextSheet from '@/components/purchase/AddItemsByTextSheet';
import BlankState from '@/components/commom/BlankState';
import LoadingPage from '@/pages/commom/LoadingPage';
import { useToast } from '@/components/ui/use-toast';
import ProductList from '@/components/shop/ProductList';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Flag, Plus, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { db } from '@/lib/firebase';
import { collection, DocumentData, getDocs } from 'firebase/firestore';

import { useDispatch, useSelector } from 'react-redux';
import { RootState } from '@/app/store';
import {
  setCurrentShopPendingProducts,
  setCurrentShopCartProducts,
} from '@/app/shop/shopSlice';

interface ShopProps {
  shop: DocumentData; //TODO: Change this type to a Shop type
  // RN-07 — called after the shop is marked completed, so Home can
  // re-derive whichever purchase is active now (or show the create CTA).
  // Only Home ever passes this — it's how CompleteShopBar knows whether to
  // render at all (HU-17: completing isn't offered from a purchase's own
  // detail view, only from the true active purchase).
  onCompleted?: () => void;
  // HU-17 — a completed purchase's detail view: every mutation control
  // (checkbox, edit/excluir, add-items FAB, complete bar) is removed from
  // the tree entirely, not just disabled.
  readOnly?: boolean;
  // HU-17 — only the detail route passes this (Home has nowhere to go
  // back to).
  onBack?: () => void;
}

const tabTriggerClassName =
  'w-full rounded-none border-b-[2.5px] border-transparent pb-2 text-[13px] font-normal text-white data-[state=active]:border-tosho-300 data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-white data-[state=active]:shadow-none';

// RN-13 — sentinel for "no category filter"/"Todos", never a real category
// name, so it can't collide with an actual category.
const ALL_CATEGORIES = 'all';
// HU-30 — sentinel for the "Prioridade" chip. Not a category: it filters on
// the orthogonal `priority` field and drops the category headings.
const PRIORITY_FILTER = '__priority__';

const categoryChipClassName =
  'shrink-0 rounded-full border border-border bg-muted px-3.5 py-1 text-xs font-medium text-muted-foreground data-[state=on]:border-transparent data-[state=on]:bg-tosho-900 data-[state=on]:text-tosho-hero-fg';

// Primary-tinted so it reads as "not a category" next to the others.
const priorityChipClassName =
  'shrink-0 gap-1.5 rounded-full border border-primary/30 bg-tosho-50 px-3.5 py-1 text-xs font-medium text-primary data-[state=on]:border-transparent data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

const CurrentShopPage: React.FC<ShopProps> = ({
  shop,
  onCompleted,
  readOnly = false,
  onBack,
}) => {
  const { user } = useContext(UserContext);

  const isDesktop = useMediaQuery('(min-width: 768px)');

  const currentShopPendingProducts = useSelector(
    (state: RootState) => state.shop.currentShopPendingProducts
  );
  const currentShopCartProducts = useSelector(
    (state: RootState) => state.shop.currentShopCartProducts
  );
  const dispatch = useDispatch();

  const [createProductsLoading, setCreateProductsLoading] = useState(false);

  const [loadingProducts, setLoadingProducts] = useState(true);

  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState('list');

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(ALL_CATEGORIES);

  const [fabExpanded, setFabExpanded] = useState(false);

  async function getProducts() {
    const pendingList: Product[] = [];
    const checkedList: Product[] = [];

    try {
      //Verification if products is empty for avoid to do a get on firestore again and replicate the products on redux state. Try to improve this approach later
      if (
        user &&
        !currentShopPendingProducts.length &&
        !currentShopCartProducts.length
      ) {
        const pendingProductsRef = collection(
          db,
          `users/${user.uid}/shops/${shop.uid}/products`
        );
        const querySnapshot = await getDocs(pendingProductsRef);

        querySnapshot.forEach((doc) => {
          const { name, quantity, category, isDone, description, price, priority } =
            doc.data();
          const product: Product = {
            uid: doc.id,
            name,
            quantity,
            category,
            isDone,
            description,
            price,
            // HU-30 — pre-existing documents have no field: treat as false.
            priority: priority ?? false,
          };

          product.isDone
            ? checkedList.push(product)
            : pendingList.push(product);
        });

        dispatch(setCurrentShopPendingProducts(pendingList));
        dispatch(setCurrentShopCartProducts(checkedList));
      }
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Ops! Algo de errado aconteceu',
        description: 'Um erro inesperado aconteceu ao carregar produtos',
      });
    } finally {
      setLoadingProducts(false);
    }
  }

  async function onSubmitProduct(
    data: z.infer<typeof ProductsCreateFormSchema>,
    form: UseFormReturn<{ text: string }>,
    closeSheet: () => void
  ): Promise<void> {
    // RN-17 — same name (case-insensitive) + category as something already
    // in the purchase (pending or cart) is skipped silently, no error.
    // Duplicates within the same pasted batch are folded in as we go, so
    // pasting the same line twice doesn't create two identical documents.
    const existingProducts = currentShopPendingProducts.concat(currentShopCartProducts);

    // Lets a custom category typed with a different case/accent resolve to
    // whatever spelling is already used in this purchase, instead of
    // starting a second group for the same category.
    const existingCategories = existingProducts.map((product) => product.category);
    const parsedProducts = handleProductsInput(data.text, existingCategories);

    if (parsedProducts.length > 30) {
      toast({
        variant: 'destructive',
        title: 'Ops! Algo de errado aconteceu',
        description: 'Limite de produtos a adicionar por vez atingido',
      });

      return;
    }

    // The parser is destination-agnostic (shared with HU-23's template
    // flow) — `isDone` is a PurchaseItem-only field, attached here rather
    // than by handleProductsInput itself.
    const productsToAdd = parsedProducts.map((product) => ({
      ...product,
      isDone: false,
    }));

    const { newItems: newProducts, duplicateNames } = dedupeIncomingItems(
      productsToAdd,
      existingProducts
    );

    // RN-17 says no *error* for duplicates, but silence makes it look like
    // the item vanished — this is an informational heads-up (soft yellow,
    // not destructive) naming what was skipped, so the user knows to go
    // check the list/cart instead of assuming something broke.
    function notifyDuplicates() {
      if (!duplicateNames.length) return;
      toast({
        variant: 'warning',
        title: 'Já estava na compra',
        description:
          duplicateNames.length === 1
            ? `"${duplicateNames[0]}" já estava na lista ou no carrinho e não foi adicionado de novo.`
            : `Já estavam na lista ou no carrinho e não foram adicionados de novo: ${duplicateNames.join(', ')}.`,
      });
    }

    if (!newProducts.length) {
      notifyDuplicates();
      form.reset();
      closeSheet();
      return;
    }

    try {
      setCreateProductsLoading(true);
      if (user) {
        const addedProducts = await addProductsToShop(
          user.uid,
          shop.uid,
          newProducts
        );

        dispatch(
          setCurrentShopPendingProducts(
            currentShopPendingProducts.concat(addedProducts)
          )
        );

        form.reset();
        notifyDuplicates();
        closeSheet();
      }
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Ops! Algo de errado aconteceu',
        description: 'Um erro inesperado aconteceu na adição de produtos',
      });
    } finally {
      setCreateProductsLoading(false);
    }
  }

  useEffect(() => {
    getProducts();
  }, []);

  // HU-30 — the list the chips act on (see browsableProducts below).
  // Computed before the loading early-return so the effect can use it.
  const priorityCount = (
    readOnly
      ? currentShopPendingProducts.concat(currentShopCartProducts)
      : currentShopPendingProducts
  ).filter((product) => product.priority).length;

  // When the last priority item is unflagged (or checked off into the
  // cart) while its filter is active, the chip disappears — fall back to
  // "Todos" instead of stranding the user on an empty list.
  useEffect(() => {
    if (selectedCategory === PRIORITY_FILTER && priorityCount === 0) {
      setSelectedCategory(ALL_CATEGORIES);
    }
  }, [selectedCategory, priorityCount]);

  if (loadingProducts) return <LoadingPage />;

  // RN-09 — derived from the current item lists on every render, never
  // stored, so it can't drift out of sync with the actual data.
  const completedCount = currentShopCartProducts.length;
  const totalCount = currentShopPendingProducts.length + completedCount;

  // HU-17 — this screen is now reused for pending/completed purchases too,
  // not just the true active one (only Home passes onCompleted for that).
  const purchaseStatus = readOnly ? 'completed' : onCompleted ? 'in-progress' : 'pending';

  // HU-17 — a completed purchase has no Lista/Carrinho split (nothing to
  // migrate between anymore): browse everything as one merged, still
  // category-grouped list instead. The editable case keeps browsing just
  // the pending list, same as before.
  const browsableProducts = readOnly
    ? currentShopPendingProducts.concat(currentShopCartProducts)
    : currentShopPendingProducts;

  // Chips reflect the categories actually present in the purchase (not
  // filtered by the current search term) — reusing the same helper that
  // groups the list itself guarantees chips never diverge from the
  // headings actually rendered below.
  const presentCategories = getSortedCategoryGroups(browsableProducts).map(
    (group) => group.category
  );

  // Guard the same render the effect above fixes, so there's no one-frame
  // flash of an empty priority list.
  const priorityFilterActive =
    selectedCategory === PRIORITY_FILTER && priorityCount > 0;

  // Client-side over the already-loaded array — no extra Firestore query.
  const visibleProducts = getVisibleItems(browsableProducts, {
    searchTerm,
    priorityOnly: priorityFilterActive,
    category:
      selectedCategory === ALL_CATEGORIES || selectedCategory === PRIORITY_FILTER
        ? undefined
        : selectedCategory,
  });

  const searchInput = browsableProducts.length > 0 && (
    <div className="relative w-full">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-[17px] w-[17px] -translate-y-1/2 text-tosho-500" />
      <Input
        value={searchTerm}
        onChange={(event) => setSearchTerm(event.target.value)}
        placeholder="Buscar item..."
        className="rounded-xl border-border bg-muted pl-10 placeholder:text-tosho-text-3"
      />
    </div>
  );

  const categoryChips = browsableProducts.length > 0 && (
    <ToggleGroup
      type="single"
      value={
        selectedCategory === PRIORITY_FILTER && !priorityFilterActive
          ? ALL_CATEGORIES
          : selectedCategory
      }
      // Radix lets you deselect the active chip in single mode, which would
      // otherwise leave an invalid empty value — fall back to "Todos".
      onValueChange={(value) => setSelectedCategory(value || ALL_CATEGORIES)}
      className="w-full justify-start gap-1.5 overflow-x-auto"
    >
      {priorityCount > 0 && (
        <ToggleGroupItem
          value={PRIORITY_FILTER}
          className={priorityChipClassName}
        >
          <Flag className="h-3.5 w-3.5" />
          Prioridade · {priorityCount}
        </ToggleGroupItem>
      )}
      <ToggleGroupItem value={ALL_CATEGORIES} className={categoryChipClassName}>
        Todos
      </ToggleGroupItem>
      {presentCategories.map((category) => (
        <ToggleGroupItem
          key={category}
          value={category}
          className={categoryChipClassName}
        >
          {category}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );

  const listContent = !browsableProducts.length ? (
    <BlankState
      image={productsBlankStateSVG}
      title={
        readOnly ? 'Nenhum produto nessa compra' : 'Nenhum produto pendente na lista'
      }
    />
  ) : visibleProducts.length ? (
    <ProductList
      products={visibleProducts}
      isCompletedShop={readOnly}
      grouped={!priorityFilterActive}
    />
  ) : (
    <BlankState image={productsBlankStateSVG} title="Nenhum item encontrado" />
  );

  if (readOnly) {
    return (
      <div className="w-full">
        <PurchaseHero
          name={shop.name}
          scheduledAt={shop.scheduledAt}
          completedCount={completedCount}
          totalCount={totalCount}
          status={purchaseStatus}
          onBack={onBack}
        />
        <section className="mx-auto flex w-full max-w-3xl flex-col items-center space-y-3 px-5 py-4 md:px-8 md:py-6">
          {searchInput}
          {categoryChips}
          {listContent}
        </section>
      </div>
    );
  }

  // RN-25/RN-14 — the complete button is always available (not gated on the
  // cart having items — you can finish a purchase with nothing checked off);
  // only the list vs. blank-state below it depends on the cart's contents.
  const cartListContent = currentShopCartProducts.length ? (
    <ProductList products={currentShopCartProducts} isCompletedShop={readOnly} />
  ) : (
    <BlankState image={cartBlankStateSVG} title="Nenhum produto no carrinho :(" />
  );

  // FAB expands into "Por template" and "Por texto livre" pills (print 06)
  // instead of opening the Sheet directly.
  const addItemsTrigger = (
    <div
      className={cn(
        'flex items-center gap-2',
        !isDesktop && 'fixed bottom-20 right-5 z-40'
      )}
    >
      {fabExpanded && (
        <>
          <AddItemsFromTemplateSheet
            userUid={user?.uid}
            shopUid={shop.uid}
            existingProducts={currentShopPendingProducts.concat(currentShopCartProducts)}
            onItemsAdded={(addedProducts) => {
              dispatch(
                setCurrentShopPendingProducts(
                  currentShopPendingProducts.concat(addedProducts)
                )
              );
            }}
            onOpenChange={(open) => {
              if (!open) setFabExpanded(false);
            }}
          />

          <AddItemsByTextSheet
            createProductsLoading={createProductsLoading}
            onProductsAdd={onSubmitProduct}
            onOpenChange={(open) => {
              if (!open) setFabExpanded(false);
            }}
          />
        </>
      )}

      <button
        type="button"
        onClick={() => setFabExpanded((expanded) => !expanded)}
        aria-label={fabExpanded ? 'Fechar' : 'Adicionar itens'}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg"
      >
        {fabExpanded ? <X className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
      </button>
    </div>
  );

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
      <PurchaseHero
        name={shop.name}
        scheduledAt={shop.scheduledAt}
        completedCount={completedCount}
        totalCount={totalCount}
        status={purchaseStatus}
        onBack={onBack}
      >
        {/* Mobile-only tabs, embedded in the same green hero box as the
            print. Desktop shows both columns at once — genuinely different
            markup, not the same tree with a column hidden via CSS. */}
        {!isDesktop && (
          <TabsList className="mt-4 grid h-auto w-full grid-cols-2 rounded-none bg-transparent p-0">
            <TabsTrigger value="list" className={tabTriggerClassName}>
              {/* ml-1 instead of a plain text space — TabsTrigger is
                  inline-flex, which turns "Lista " and this span into two
                  separate flex items; a trailing space at the edge of a
                  flex item's box gets collapsed away by the browser. */}
              Lista<span className="ml-1 font-normal opacity-70">({currentShopPendingProducts.length})</span>
            </TabsTrigger>
            <TabsTrigger value="cart" className={tabTriggerClassName}>
              Carrinho<span className="ml-1 font-normal opacity-70">({currentShopCartProducts.length})</span>
            </TabsTrigger>
          </TabsList>
        )}
      </PurchaseHero>

      {isDesktop ? (
        <div className="grid grid-cols-2 px-8 py-6">
          <section className="min-w-0 flex flex-col items-center space-y-3 pr-6">
            <div className="flex w-full flex-col">
              <h2 className="text-base font-semibold text-foreground">Lista</h2>
              <p className="text-xs text-muted-foreground">
                {currentShopPendingProducts.length}{' '}
                {currentShopPendingProducts.length === 1 ? 'item' : 'itens'}
              </p>
            </div>
            {searchInput}
            {categoryChips}
            {listContent}
            <div className="flex w-full justify-end">{addItemsTrigger}</div>
          </section>
          <section className="min-w-0 flex w-full flex-col items-center space-y-3 border-l border-border pl-6">
            {onCompleted && (
              <CompleteShopBar
                cartItemCount={currentShopCartProducts.length}
                pendingItemCount={currentShopPendingProducts.length}
                onCompleted={onCompleted}
              />
            )}
            {cartListContent}
          </section>
        </div>
      ) : (
        <>
          <TabsContent value="list" forceMount hidden={activeTab !== 'list'}>
            {/* pb-36 clears the fixed FAB (bottom-20 + its own 44px height
                = 124px from the viewport bottom) with a safety margin, so
                it never overlaps the last card's edit/delete icons. */}
            <section className="flex flex-col items-center justify-center space-y-3 px-5 pt-4 pb-36">
              {searchInput}
              {categoryChips}
              {listContent}
              {addItemsTrigger}
            </section>
          </TabsContent>
          <TabsContent value="cart" forceMount hidden={activeTab !== 'cart'}>
            {/* pb-28 keeps the last card clear of CompleteShopBar's fixed
                position above the bottom nav — only needed when the bar
                actually renders. */}
            <section
              className={cn(
                'flex w-full flex-col items-center px-5 py-4',
                onCompleted ? 'pb-28' : 'pb-4'
              )}
            >
              {onCompleted && (
                <CompleteShopBar
                  cartItemCount={currentShopCartProducts.length}
                  pendingItemCount={currentShopPendingProducts.length}
                  onCompleted={onCompleted}
                />
              )}
              {cartListContent}
            </section>
          </TabsContent>
        </>
      )}
    </Tabs>
  );
};

export default CurrentShopPage;
