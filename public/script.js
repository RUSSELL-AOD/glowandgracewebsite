function renderProductCard(product) {
    const imgSrc = product.image || '/images/body-lotion.jpg';
    return `
        <div class="product-card" data-id="${product.product_id}">
            <div class="product-img-wrap">
                <img src="${imgSrc}" alt="${product.product_name}" style="width:100%; height:100%; object-fit:cover;">
            </div>
            <h3>${product.product_name}</h3>
            <p>$${Number(product.price).toFixed(2)}</p>
        </div>
    `;
}